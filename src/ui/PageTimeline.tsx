import { TimelineWindowControls } from './TimelineWindowControls';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import type { AudioClip, Command, Layer, Motion, Page, Project } from '../core/project';
import { PAGE_TIME_LIMIT } from '../core/project';
import { DEFAULT_PIVOT, sampleMotion } from '../core/timeline';
import {
  audioTrackGap,
  layerClipEnd,
  layersOnTrack,
  MIN_CLIP_SECONDS,
  pageExtent,
  trackGap,
} from '../core/timeline-model';
import { Field } from './RibbonControls';
import { playTimelineSound } from './timeline-sound';

type LayerPatch = Partial<Omit<Layer, 'id' | 'type'>>;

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

const MIN_EXTENT_SECONDS = 6;
const RANGE_BAR_HEIGHT = 18;
const RULER_HEIGHT = 28;
const DIVIDER_HEIGHT = 7;

function timelineExtent(project: Project, page: Page) {
  let end = pageExtent(page, MIN_EXTENT_SECONDS);
  for (const track of [page.music, page.voice]) {
    if (!track) continue;
    const duration = project.assets.find((asset) => asset.id === track.assetId)?.duration;
    end = Math.max(end, track.startAt + (typeof duration === 'number' ? duration : 3));
  }
  return Math.min(PAGE_TIME_LIMIT, Math.max(MIN_EXTENT_SECONDS, Math.ceil(end * 2) / 2));
}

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
  extent,
  trackName,
  locked,
  onPatch,
  onSeek,
  onNotice,
  onDelete,
}: {
  layer: Layer;
  time: number;
  extent: number;
  trackName: string;
  locked: boolean;
  onPatch: (patch: LayerPatch) => void;
  onSeek: (time: number) => void;
  onNotice: (message: string) => void;
  onDelete: () => void;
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
        <span>
          {layer.type === 'image' ? '图片' : '文字'} · {trackName}
        </span>
      </div>
      <div className="field-grid">
        <Field
          label="片段起点（秒）"
          type="number"
          min={0}
          max={PAGE_TIME_LIMIT}
          step={0.05}
          value={layer.appearAt}
          onChange={(value) =>
            onPatch({
              appearAt: clamp(roundTime(finite(Number(value)), 0.01), 0, PAGE_TIME_LIMIT),
            })
          }
        />
        <Field
          label="片段时长（秒）"
          type="number"
          min={0.1}
          max={PAGE_TIME_LIMIT}
          step={0.05}
          value={layer.duration ?? Math.max(0.1, Math.round((extent - layer.appearAt) * 100) / 100)}
          onChange={(value) =>
            onPatch({
              duration: clamp(roundTime(finite(Number(value)), 0.01), 0.1, PAGE_TIME_LIMIT),
            })
          }
        />
        <button
          type="button"
          className="timeline-seek-button"
          onClick={() => onSeek(layer.appearAt)}
          title="把播放头移到片段起点"
        >
          定位起点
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
      <button type="button" className="danger full" disabled={locked} onClick={onDelete}>
        删除片段
      </button>
      {locked && <p className="help">所在对象轨已锁定，先解锁才能移动、裁剪或删除片段。</p>}
    </div>
  );
}

type TimelineSelection = { kind: 'layer'; id: string } | { kind: 'audio'; id: string } | null;
type GestureMode = 'move' | 'trim-start' | 'trim-end';
type Draft = {
  kind: 'layer' | 'audio';
  id: string;
  trackId: string;
  start: number;
  end: number;
  offset?: number;
};
type Gesture = {
  kind: 'layer' | 'audio';
  id: string;
  mode: GestureMode;
  startX: number;
  startY: number;
  pps: number;
  originalStart: number;
  originalEnd: number;
  originalTrackId: string;
  offset: number;
  loop: boolean;
  assetDuration: number;
  openEnded: boolean;
  moved: boolean;
  preview: Draft;
};

function trackLabel(count: number, index: number) {
  return '对象 ' + (count - index);
}

function audioTrackLabel(index: number) {
  return '音频 ' + (index + 1);
}

function AudioClipControls({
  clip,
  trackName,
  assetName,
  muted,
  locked,
  onPatch,
  onRemove,
  onPlay,
  onStop,
}: {
  clip: AudioClip;
  trackName: string;
  assetName: string;
  muted: boolean;
  locked: boolean;
  onPatch: (patch: Partial<AudioClip>) => void;
  onRemove: () => void;
  onPlay?: (assetId: string) => void;
  onStop?: () => void;
}) {
  return (
    <div className="timeline-controls-body" data-testid="timeline-audio-controls">
      <div className="timeline-controls-title">
        <strong title={assetName}>{assetName}</strong>
        <span>
          {trackName}
          {muted ? ' · 已静音' : ''}
        </span>
      </div>
      <Field
        label="起点（秒）"
        type="number"
        min={0}
        max={PAGE_TIME_LIMIT}
        step={0.05}
        value={clip.startAt}
        disabled={locked}
        onChange={(value) =>
          onPatch({ startAt: clamp(roundTime(finite(Number(value)), 0.01), 0, PAGE_TIME_LIMIT) })
        }
      />
      <Field
        label="片段时长（秒）"
        type="number"
        min={0.1}
        max={PAGE_TIME_LIMIT}
        step={0.05}
        value={clip.duration}
        disabled={locked}
        onChange={(value) =>
          onPatch({ duration: clamp(roundTime(finite(Number(value)), 0.01), 0.1, PAGE_TIME_LIMIT) })
        }
      />
      <Field
        label="源内偏移（秒）"
        type="number"
        min={0}
        max={PAGE_TIME_LIMIT}
        step={0.05}
        value={clip.offset}
        disabled={locked}
        onChange={(value) =>
          onPatch({ offset: clamp(roundTime(finite(Number(value)), 0.01), 0, PAGE_TIME_LIMIT) })
        }
      />
      <Field
        label="音量 0—1"
        type="number"
        min={0}
        max={1}
        step={0.05}
        value={clip.volume}
        onChange={(value) => onPatch({ volume: clamp(finite(Number(value), 0.8), 0, 1) })}
      />
      <label className="checkbox">
        <input
          type="checkbox"
          checked={clip.loop}
          onChange={(event) => onPatch({ loop: event.target.checked })}
        />
        逐片循环
      </label>
      <div className="row">
        <button type="button" disabled={!onPlay} onClick={() => onPlay?.(clip.assetId)}>
          试听
        </button>
        <button type="button" disabled={!onStop} onClick={onStop}>
          停止
        </button>
      </div>
      <button type="button" className="danger full" disabled={locked} onClick={onRemove}>
        移除片段
      </button>
      {locked && <p className="help">所在音频轨已锁定，先解锁才能移动、裁剪或删除片段。</p>}
    </div>
  );
}

function VerticalRange({
  label,
  testId,
  rows,
  rowHeight,
  scroll,
  onScroll,
  onRowHeight,
}: {
  label: string;
  testId: string;
  rows: number;
  rowHeight: number;
  scroll: number;
  onScroll: (value: number) => void;
  onRowHeight: (value: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(120);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setHeight(Math.max(20, entry.contentRect.height)),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const total = Math.max(1, rows * rowHeight);
  const maxScroll = Math.max(0, total - height);
  const thumbHeight = clamp((height * height) / Math.max(total, height), 16, height);
  const thumbTop = maxScroll > 0 ? (scroll / maxScroll) * (height - thumbHeight) : 0;

  function begin(event: ReactPointerEvent<HTMLElement>, mode: 'pan' | 'top' | 'bottom') {
    const inputWindow = event.currentTarget.ownerDocument.defaultView ?? window;
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startY = event.clientY;
    const startScroll = scroll;
    const startRow = rowHeight;
    const move = (moveEvent: PointerEvent) => {
      const dy = moveEvent.clientY - startY;
      if (mode === 'pan') {
        const delta = height - thumbHeight > 0 ? (dy / (height - thumbHeight)) * maxScroll : 0;
        onScroll(clamp(startScroll + delta, 0, maxScroll));
      } else {
        onRowHeight(clamp(startRow + (mode === 'top' ? dy : -dy) * 0.35, 24, 84));
      }
    };
    const end = () => {
      inputWindow.removeEventListener('pointermove', move);
      inputWindow.removeEventListener('pointerup', end);
      inputWindow.removeEventListener('pointercancel', end);
    };
    inputWindow.addEventListener('pointermove', move);
    inputWindow.addEventListener('pointerup', end);
    inputWindow.addEventListener('pointercancel', end);
  }

  return (
    <div
      ref={ref}
      className="timeline-vrange"
      data-testid={testId}
      role="scrollbar"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={Math.round(maxScroll)}
      aria-valuenow={Math.round(scroll)}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === '+' || event.key === '=' || event.key === '-') {
          event.preventDefault();
          onRowHeight(clamp(rowHeight + (event.key === '-' ? -4 : 4), 24, 84));
          return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const step = event.shiftKey ? rowHeight : 24;
          onScroll(clamp(scroll + (event.key === 'ArrowDown' ? step : -step), 0, maxScroll));
        }
      }}
    >
      <div
        className="timeline-vthumb"
        style={{ top: thumbTop, height: thumbHeight }}
        onPointerDown={(event) => begin(event, 'pan')}
      >
        <span
          className="timeline-vhandle top"
          role="button"
          aria-label={label + ' 上端'}
          tabIndex={-1}
          onPointerDown={(event) => begin(event, 'top')}
        />
        <span
          className="timeline-vhandle bottom"
          role="button"
          aria-label={label + ' 下端'}
          tabIndex={-1}
          onPointerDown={(event) => begin(event, 'bottom')}
        />
      </div>
    </div>
  );
}

export type PageTimelineProps = {
  project: Project;
  page: Page;
  selectedLayerId: string;
  selectedTrackId: string;
  time: number;
  onTime: (time: number) => void;
  onSelectTrack: (trackId: string) => void;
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
  selectedTrackId,
  time,
  onTime,
  onSelectTrack,
  onSelectLayer,
  onCommand,
  missing,
  onPlay,
  onStop,
}: PageTimelineProps) {
  const duration = useMemo(() => timelineExtent(project, page), [project.assets, page]);
  const audioAssets = useMemo(
    () => project.assets.filter((asset) => asset.kind === 'audio'),
    [project.assets],
  );
  const [view, setView] = useState({ start: 0, end: MIN_EXTENT_SECONDS });
  const [width, setWidth] = useState(640);
  const [playing, setPlaying] = useState(false);
  const [selection, setSelection] = useState<TimelineSelection>(
    selectedLayerId ? { kind: 'layer', id: selectedLayerId } : null,
  );
  const [audioAssetId, setAudioAssetId] = useState(audioAssets[0]?.id ?? '');
  const [audioTrackId, setAudioTrackId] = useState('');
  const [objectRowHeight, setObjectRowHeight] = useState(34);
  const [audioRowHeight, setAudioRowHeight] = useState(34);
  const [objectScroll, setObjectScroll] = useState(0);
  const [audioScroll, setAudioScroll] = useState(0);
  const [split, setSplit] = useState(0.52);
  const [notice, setNotice] = useState('');
  const [dropTrack, setDropTrack] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const objectGroupRef = useRef<HTMLDivElement>(null);
  const audioGroupRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const rangeRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const durationRef = useRef(duration);
  durationRef.current = duration;

  const span = Math.max(0.2, view.end - view.start);
  const cssPx = width / span;
  const tickStep = chooseTickStep(cssPx);
  const ticks: number[] = [];
  for (
    let index = Math.ceil(view.start / tickStep);
    index * tickStep <= view.end + 1e-9;
    index += 1
  )
    ticks.push(index * tickStep);
  const currentX = (time - view.start) * cssPx;
  const withinView = currentX >= -1 && currentX <= width + 1;

  const selectedLayer = page.layers.find((layer) => layer.id === selectedLayerId);
  const selectedAudio =
    selection?.kind === 'audio'
      ? page.audioClips.find((clip) => clip.id === selection.id)
      : undefined;
  const selectedAudioTrack = selectedAudio
    ? page.audioTracks.find((track) => track.id === selectedAudio.trackId)
    : undefined;
  const selectedAudioAsset = selectedAudio
    ? project.assets.find((asset) => asset.id === selectedAudio.assetId)
    : undefined;
  const activeTrackId =
    selection?.kind === 'layer'
      ? selectedLayer?.trackId
      : selection?.kind === 'audio'
        ? selectedAudio?.trackId
        : selectedTrackId;
  const effectiveAudioTrackId =
    audioTrackId && page.audioTracks.some((track) => track.id === audioTrackId)
      ? audioTrackId
      : (page.audioTracks[0]?.id ?? '');
  const chosenAssetId = audioAssets.some((asset) => asset.id === audioAssetId)
    ? audioAssetId
    : (audioAssets[0]?.id ?? '');

  useEffect(() => {
    const element = rightRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.max(200, entry.contentRect.width)),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setView({ start: 0, end: Math.max(MIN_EXTENT_SECONDS, durationRef.current) });
    setPlaying(false);
    setSelection(null);
    setDraft(null);
    setObjectScroll(0);
    setAudioScroll(0);
  }, [page.id]);

  // When the page grows while the view is still fully zoomed out, follow it.
  const previousDuration = useRef(duration);
  useEffect(() => {
    if (view.end >= previousDuration.current - 0.01 && duration > view.end)
      setView((current) => ({ ...current, end: duration }));
    previousDuration.current = duration;
  }, [duration]);

  useEffect(() => {
    if (selectedLayerId) setSelection({ kind: 'layer', id: selectedLayerId });
    else setSelection((current) => (current?.kind === 'layer' ? null : current));
  }, [selectedLayerId]);

  useEffect(() => {
    if (selection?.kind === 'layer' && !page.layers.some((layer) => layer.id === selection.id))
      setSelection(null);
    if (selection?.kind === 'audio' && !page.audioClips.some((clip) => clip.id === selection.id))
      setSelection(null);
  }, [page.layers, page.audioClips, selection]);

  useEffect(() => {
    if (!audioAssets.length) {
      setAudioAssetId('');
      return;
    }
    if (!audioAssets.some((asset) => asset.id === audioAssetId)) setAudioAssetId(audioAssets[0].id);
  }, [audioAssets, audioAssetId]);

  useEffect(() => {
    if (selectedTrackId && page.audioTracks.some((track) => track.id === selectedTrackId))
      setAudioTrackId(selectedTrackId);
  }, [selectedTrackId, page.audioTracks]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4200);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!playing) return;
    const from = time >= duration ? 0 : time;
    const stopSound = playTimelineSound(project, page, from, setNotice);
    const started = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const next = Math.min(duration, from + (now - started) / 1000);
      onTime(next);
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
    // The playhead at press time is the clock origin; later moves must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, duration]);

  useEffect(() => {
    if (!playing) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setPlaying(false);
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [playing]);

  function clampScroll(kind: 'object' | 'audio', value: number) {
    const rows = kind === 'object' ? page.objectTracks.length : page.audioTracks.length;
    const rowHeight = kind === 'object' ? objectRowHeight : audioRowHeight;
    const element = kind === 'object' ? objectGroupRef.current : audioGroupRef.current;
    const visible = element ? element.clientHeight : 0;
    return clamp(value, 0, Math.max(0, rows * rowHeight - visible));
  }

  function seek(next: number) {
    setPlaying(false);
    onTime(clamp(roundTime(next, 0.01), 0, duration));
  }

  function fitTimeline() {
    setView({ start: 0, end: duration });
  }

  function selectLayerClip(layer: Layer) {
    setSelection({ kind: 'layer', id: layer.id });
    onSelectTrack(layer.trackId);
    onSelectLayer(layer.id);
    setNotice('');
  }

  function selectAudioClip(clip: AudioClip) {
    setSelection({ kind: 'audio', id: clip.id });
    onSelectTrack(clip.trackId);
    onSelectLayer('');
    setNotice('');
  }

  function selectTrack(trackId: string) {
    setSelection(null);
    onSelectTrack(trackId);
    onSelectLayer('');
  }

  function patchTrack(
    group: 'object' | 'audio',
    trackId: string,
    patch: { locked?: boolean; visible?: boolean; muted?: boolean; name?: string },
  ) {
    onCommand({ type: 'track.patch', pageId: page.id, group, trackId, patch });
  }

  function addTrack(group: 'object' | 'audio') {
    onCommand({ type: 'track.add', pageId: page.id, group });
    setNotice(group === 'object' ? '已在最上方新增对象轨' : '已在最下方新增音频轨');
  }

  function insertAudio(trackId?: string) {
    const asset = audioAssets.find((item) => item.id === chosenAssetId);
    if (!asset) {
      setNotice('先在素材库导入音频素材');
      return;
    }
    const target =
      trackId ??
      (page.audioTracks.some((track) => track.id === effectiveAudioTrackId)
        ? effectiveAudioTrackId
        : undefined);
    const targetTrack = page.audioTracks.find((track) => track.id === target);
    if (targetTrack?.locked) {
      setNotice('音频轨已锁定，先解锁再插入');
      return;
    }
    onCommand({
      type: 'audio.add',
      pageId: page.id,
      assetId: asset.id,
      at: clamp(roundTime(time, 0.05), 0, PAGE_TIME_LIMIT),
      trackId: target,
    });
    setNotice('已把「' + asset.name + '」放到 ' + formatSeconds(time));
  }

  function deleteSelection() {
    if (selection?.kind === 'layer') {
      const layer = page.layers.find((item) => item.id === selection.id);
      if (!layer) return;
      const track = page.objectTracks.find((item) => item.id === layer.trackId);
      if (track?.locked) {
        setNotice('对象轨已锁定，先解锁再删除');
        return;
      }
      onCommand({ type: 'layer.delete', pageId: page.id, layerId: layer.id });
      onSelectLayer('');
      setSelection(null);
    } else if (selection?.kind === 'audio') {
      const clip = page.audioClips.find((item) => item.id === selection.id);
      const track = clip ? page.audioTracks.find((item) => item.id === clip.trackId) : undefined;
      if (track?.locked) {
        setNotice('音频轨已锁定，先解锁再删除');
        return;
      }
      onCommand({ type: 'audio.delete', pageId: page.id, clipId: selection.id });
      setSelection(null);
    }
  }

  function nudgeSelection(delta: number) {
    if (selection?.kind === 'layer') {
      const layer = page.layers.find((item) => item.id === selection.id);
      if (!layer) return;
      if (page.objectTracks.find((track) => track.id === layer.trackId)?.locked) {
        setNotice('对象轨已锁定');
        return;
      }
      onCommand({
        type: 'layer.patch',
        pageId: page.id,
        layerId: layer.id,
        patch: {
          appearAt: clamp(roundTime(layer.appearAt + delta, 0.01), 0, PAGE_TIME_LIMIT),
        },
      });
    } else if (selection?.kind === 'audio') {
      const clip = page.audioClips.find((item) => item.id === selection.id);
      if (!clip) return;
      if (page.audioTracks.find((track) => track.id === clip.trackId)?.locked) {
        setNotice('音频轨已锁定');
        return;
      }
      onCommand({
        type: 'audio.patch',
        pageId: page.id,
        clipId: clip.id,
        patch: {
          startAt: clamp(roundTime(clip.startAt + delta, 0.01), 0, PAGE_TIME_LIMIT),
        },
      });
    }
  }

  function onTimelineKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (isTyping(event.target)) return;
    const target = event.target as HTMLElement;
    if (event.key === ' ' && !target.closest('button') && !target.closest('[role="button"]')) {
      event.preventDefault();
      if (playing) setPlaying(false);
      else {
        if (time >= duration) onTime(0);
        setPlaying(true);
      }
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const direction = event.key === 'ArrowRight' ? 1 : -1;
      if (event.altKey) {
        event.preventDefault();
        nudgeSelection(direction * (event.shiftKey ? 1 : 0.1));
        return;
      }
      event.preventDefault();
      seek(time + direction * (event.shiftKey ? 1 : 0.1));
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
      event.preventDefault();
      deleteSelection();
    }
  }

  function rulerSeek(clientX: number) {
    const rect = rightRef.current?.getBoundingClientRect();
    if (!rect) return;
    seek(view.start + (clientX - rect.left) / cssPx);
  }

  function beginScrub(event: ReactPointerEvent<HTMLDivElement>) {
    const inputWindow = event.currentTarget.ownerDocument.defaultView ?? window;
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    rulerSeek(event.clientX);
    const move = (moveEvent: PointerEvent) => rulerSeek(moveEvent.clientX);
    const end = () => {
      inputWindow.removeEventListener('pointermove', move);
      inputWindow.removeEventListener('pointerup', end);
      inputWindow.removeEventListener('pointercancel', end);
    };
    inputWindow.addEventListener('pointermove', move);
    inputWindow.addEventListener('pointerup', end);
    inputWindow.addEventListener('pointercancel', end);
  }

  function beginRangeDrag(event: ReactPointerEvent<HTMLElement>, mode: 'pan' | 'left' | 'right') {
    const inputWindow = event.currentTarget.ownerDocument.defaultView ?? window;
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = rangeRef.current?.getBoundingClientRect();
    if (!rect) return;
    const startX = event.clientX;
    const original = { ...view };
    const minimum = Math.min(duration, 0.5);
    const move = (moveEvent: PointerEvent) => {
      const delta = ((moveEvent.clientX - startX) / rect.width) * duration;
      if (mode === 'pan') {
        const shift = clamp(delta, -original.start, duration - original.end);
        setView({ start: original.start + shift, end: original.end + shift });
      } else if (mode === 'left') {
        setView({
          start: clamp(original.start + delta, 0, original.end - minimum),
          end: original.end,
        });
      } else {
        setView({
          start: original.start,
          end: clamp(original.end + delta, original.start + minimum, duration),
        });
      }
    };
    const end = () => {
      inputWindow.removeEventListener('pointermove', move);
      inputWindow.removeEventListener('pointerup', end);
      inputWindow.removeEventListener('pointercancel', end);
    };
    inputWindow.addEventListener('pointermove', move);
    inputWindow.addEventListener('pointerup', end);
    inputWindow.addEventListener('pointercancel', end);
  }

  function beginDivider(event: ReactPointerEvent<HTMLDivElement>) {
    const inputWindow = event.currentTarget.ownerDocument.defaultView ?? window;
    if (event.button !== 0) return;
    event.preventDefault();
    const host = mainRef.current;
    const startY = event.clientY;
    const original = split;
    const available = host
      ? Math.max(120, host.clientHeight - RANGE_BAR_HEIGHT - RULER_HEIGHT - DIVIDER_HEIGHT)
      : 240;
    const move = (moveEvent: PointerEvent) => {
      setSplit(clamp(original + (moveEvent.clientY - startY) / available, 0.18, 0.82));
    };
    const end = () => {
      inputWindow.removeEventListener('pointermove', move);
      inputWindow.removeEventListener('pointerup', end);
      inputWindow.removeEventListener('pointercancel', end);
    };
    inputWindow.addEventListener('pointermove', move);
    inputWindow.addEventListener('pointerup', end);
    inputWindow.addEventListener('pointercancel', end);
  }

  function trackAtPointer(kind: 'object' | 'audio', clientY: number): string | null {
    const group = kind === 'object' ? objectGroupRef.current : audioGroupRef.current;
    if (!group) return null;
    const rect = group.getBoundingClientRect();
    const scroll = kind === 'object' ? objectScroll : audioScroll;
    const rowHeight = kind === 'object' ? objectRowHeight : audioRowHeight;
    const index = Math.floor((clientY - rect.top + scroll) / rowHeight);
    const tracks = kind === 'object' ? page.objectTracks : page.audioTracks;
    return tracks[index]?.id ?? null;
  }

  function updateGesture(event: PointerEvent, gesture: Gesture) {
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (!gesture.moved && Math.hypot(dx, dy) > 3) gesture.moved = true;
    const delta = dx / gesture.pps;
    if (gesture.kind === 'layer') {
      const layer = page.layers.find((item) => item.id === gesture.id);
      if (!layer) return;
      if (gesture.mode === 'move') {
        let trackId = gesture.originalTrackId;
        const hovered = trackAtPointer('object', event.clientY);
        if (hovered && !page.objectTracks.find((track) => track.id === hovered)?.locked)
          trackId = hovered;
        let gap = trackGap(
          page,
          trackId,
          gesture.id,
          gesture.originalStart,
          gesture.originalEnd,
          duration,
        );
        if (!gap) {
          trackId = gesture.originalTrackId;
          gap = trackGap(
            page,
            trackId,
            gesture.id,
            gesture.originalStart,
            gesture.originalEnd,
            duration,
          );
        }
        if (!gap) gap = { start: 0, end: Number.POSITIVE_INFINITY };
        const length = gesture.originalEnd - gesture.originalStart;
        const maxStart = gesture.openEnded
          ? Math.min(gap.end, duration) - MIN_CLIP_SECONDS
          : Math.min(gap.end, PAGE_TIME_LIMIT) - length;
        const start = clamp(
          gesture.originalStart + delta,
          gap.start,
          Math.max(gap.start, maxStart),
        );
        const end = gesture.openEnded ? duration : start + length;
        gesture.preview = { kind: 'layer', id: gesture.id, trackId, start, end };
        setDraft(gesture.preview);
      } else if (gesture.mode === 'trim-start') {
        const gap = trackGap(
          page,
          gesture.originalTrackId,
          gesture.id,
          gesture.originalStart,
          gesture.originalEnd,
          duration,
        ) ?? { start: 0, end: Number.POSITIVE_INFINITY };
        const start = clamp(
          gesture.originalStart + delta,
          gap.start,
          gesture.originalEnd - MIN_CLIP_SECONDS,
        );
        gesture.preview = {
          kind: 'layer',
          id: gesture.id,
          trackId: gesture.originalTrackId,
          start,
          end: gesture.originalEnd,
        };
        setDraft(gesture.preview);
      } else {
        const gap = trackGap(
          page,
          gesture.originalTrackId,
          gesture.id,
          gesture.originalStart,
          gesture.originalEnd,
          duration,
        ) ?? { start: 0, end: Number.POSITIVE_INFINITY };
        const end = clamp(
          gesture.originalEnd + delta,
          gesture.originalStart + MIN_CLIP_SECONDS,
          Math.min(gap.end, PAGE_TIME_LIMIT),
        );
        gesture.preview = {
          kind: 'layer',
          id: gesture.id,
          trackId: gesture.originalTrackId,
          start: gesture.originalStart,
          end,
        };
        setDraft(gesture.preview);
      }
      return;
    }
    const clip = page.audioClips.find((item) => item.id === gesture.id);
    if (!clip) return;
    if (gesture.mode === 'move') {
      let trackId = gesture.originalTrackId;
      const hovered = trackAtPointer('audio', event.clientY);
      if (hovered) trackId = hovered;
      let gap = audioTrackGap(
        page,
        trackId,
        gesture.id,
        gesture.originalStart,
        gesture.originalEnd,
      );
      if (!gap) {
        trackId = gesture.originalTrackId;
        gap = audioTrackGap(page, trackId, gesture.id, gesture.originalStart, gesture.originalEnd);
      }
      if (!gap) gap = { start: 0, end: Number.POSITIVE_INFINITY };
      const length = gesture.originalEnd - gesture.originalStart;
      const start = clamp(
        gesture.originalStart + delta,
        gap.start,
        Math.max(gap.start, Math.min(gap.end, PAGE_TIME_LIMIT) - length),
      );
      gesture.preview = {
        kind: 'audio',
        id: gesture.id,
        trackId,
        start,
        end: start + length,
        offset: gesture.offset,
      };
      setDraft(gesture.preview);
    } else if (gesture.mode === 'trim-start') {
      const gap = audioTrackGap(
        page,
        gesture.originalTrackId,
        gesture.id,
        gesture.originalStart,
        gesture.originalEnd,
      ) ?? { start: 0, end: Number.POSITIVE_INFINITY };
      const sourceFloor = gesture.loop
        ? gap.start
        : Math.max(gap.start, gesture.originalStart - gesture.offset);
      const start = clamp(
        gesture.originalStart + delta,
        sourceFloor,
        gesture.originalEnd - MIN_CLIP_SECONDS,
      );
      const offset = Math.max(0, gesture.offset + (start - gesture.originalStart));
      gesture.preview = {
        kind: 'audio',
        id: gesture.id,
        trackId: gesture.originalTrackId,
        start,
        end: gesture.originalEnd,
        offset,
      };
      setDraft(gesture.preview);
    } else {
      const gap = audioTrackGap(
        page,
        gesture.originalTrackId,
        gesture.id,
        gesture.originalStart,
        gesture.originalEnd,
      ) ?? { start: 0, end: Number.POSITIVE_INFINITY };
      let maxEnd = Math.min(gap.end, PAGE_TIME_LIMIT);
      if (!gesture.loop && gesture.assetDuration > 0)
        maxEnd = Math.min(maxEnd, gesture.originalStart + gesture.assetDuration - gesture.offset);
      const end = clamp(
        gesture.originalEnd + delta,
        gesture.originalStart + MIN_CLIP_SECONDS,
        Math.max(gesture.originalStart + MIN_CLIP_SECONDS, maxEnd),
      );
      gesture.preview = {
        kind: 'audio',
        id: gesture.id,
        trackId: gesture.originalTrackId,
        start: gesture.originalStart,
        end,
        offset: gesture.offset,
      };
      setDraft(gesture.preview);
    }
  }

  function commitGesture(gesture: Gesture) {
    const preview = gesture.preview;
    const start = clamp(roundTime(preview.start, 0.05), 0, PAGE_TIME_LIMIT);
    const end = clamp(roundTime(preview.end, 0.05), start + MIN_CLIP_SECONDS, PAGE_TIME_LIMIT);
    if (gesture.kind === 'layer') {
      const patch: LayerPatch = { appearAt: start, trackId: preview.trackId };
      const openEndedMove = gesture.mode === 'move' && gesture.openEnded;
      if (!openEndedMove) patch.duration = Math.max(MIN_CLIP_SECONDS, end - start);
      const sameTrack = preview.trackId === gesture.originalTrackId;
      const sameStart = Math.abs(start - gesture.originalStart) < 0.001;
      const sameLength =
        openEndedMove ||
        Math.abs(end - start - (gesture.originalEnd - gesture.originalStart)) < 0.001;
      if (sameTrack && sameStart && sameLength) return;
      onCommand({ type: 'layer.patch', pageId: page.id, layerId: gesture.id, patch });
      return;
    }
    const patch: Partial<AudioClip> = {
      trackId: preview.trackId,
      startAt: start,
      duration: Math.max(MIN_CLIP_SECONDS, end - start),
      offset: Math.max(0, roundTime(preview.offset ?? gesture.offset, 0.05)),
    };
    const sameTrack = preview.trackId === gesture.originalTrackId;
    const sameStart = Math.abs(start - gesture.originalStart) < 0.001;
    const sameLength =
      Math.abs(end - start - (gesture.originalEnd - gesture.originalStart)) < 0.001;
    const sameOffset = Math.abs((patch.offset ?? 0) - gesture.offset) < 0.001;
    if (sameTrack && sameStart && sameLength && sameOffset) return;
    onCommand({ type: 'audio.patch', pageId: page.id, clipId: gesture.id, patch });
  }

  function beginGesture(
    event: ReactPointerEvent<HTMLElement>,
    kind: 'layer' | 'audio',
    id: string,
    mode: GestureMode,
  ) {
    const inputWindow = event.currentTarget.ownerDocument.defaultView ?? window;
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    setPlaying(false);
    if (kind === 'layer') {
      const layer = page.layers.find((item) => item.id === id);
      if (!layer) return;
      const track = page.objectTracks.find((item) => item.id === layer.trackId);
      if (track?.locked) {
        setNotice('对象轨已锁定，先解锁再移动或裁剪');
        return;
      }
      selectLayerClip(layer);
      const originalEnd = layerClipEnd(page, layer, duration);
      const gesture: Gesture = {
        kind,
        id,
        mode,
        startX: event.clientX,
        startY: event.clientY,
        pps: cssPx,
        originalStart: layer.appearAt,
        originalEnd,
        originalTrackId: layer.trackId,
        offset: 0,
        loop: false,
        assetDuration: 0,
        openEnded: layer.duration === null,
        moved: false,
        preview: {
          kind,
          id,
          trackId: layer.trackId,
          start: layer.appearAt,
          end: originalEnd,
        },
      };
      gestureRef.current = gesture;
      setDraft(gesture.preview);
      const move = (moveEvent: PointerEvent) => updateGesture(moveEvent, gesture);
      const end = () => {
        inputWindow.removeEventListener('pointermove', move);
        inputWindow.removeEventListener('pointerup', end);
        inputWindow.removeEventListener('pointercancel', end);
        gestureRef.current = null;
        setDraft(null);
        if (gesture.moved) commitGesture(gesture);
      };
      inputWindow.addEventListener('pointermove', move);
      inputWindow.addEventListener('pointerup', end);
      inputWindow.addEventListener('pointercancel', end);
      return;
    }
    const clip = page.audioClips.find((item) => item.id === id);
    if (!clip) return;
    const audioTrack = page.audioTracks.find((item) => item.id === clip.trackId);
    if (audioTrack?.locked) {
      setNotice('音频轨已锁定，先解锁再移动或裁剪');
      return;
    }
    selectAudioClip(clip);
    const asset = project.assets.find((item) => item.id === clip.assetId);
    const gesture: Gesture = {
      kind,
      id,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      pps: cssPx,
      originalStart: clip.startAt,
      originalEnd: clip.startAt + clip.duration,
      originalTrackId: clip.trackId,
      offset: clip.offset,
      loop: clip.loop,
      assetDuration: asset?.duration ?? 0,
      openEnded: false,
      moved: false,
      preview: {
        kind,
        id,
        trackId: clip.trackId,
        start: clip.startAt,
        end: clip.startAt + clip.duration,
        offset: clip.offset,
      },
    };
    gestureRef.current = gesture;
    setDraft(gesture.preview);
    const move = (moveEvent: PointerEvent) => updateGesture(moveEvent, gesture);
    const end = () => {
      inputWindow.removeEventListener('pointermove', move);
      inputWindow.removeEventListener('pointerup', end);
      inputWindow.removeEventListener('pointercancel', end);
      gestureRef.current = null;
      setDraft(null);
      if (gesture.moved) commitGesture(gesture);
    };
    inputWindow.addEventListener('pointermove', move);
    inputWindow.addEventListener('pointerup', end);
    inputWindow.addEventListener('pointercancel', end);
  }

  function allowAudioDrop(event: ReactDragEvent<HTMLDivElement>, trackId: string) {
    const types = Array.from(event.dataTransfer.types);
    if (!types.includes('application/x-ubfoldia-asset') && !types.includes('text/plain')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropTrack(trackId);
  }

  function dropAudio(event: ReactDragEvent<HTMLDivElement>, trackId: string) {
    event.preventDefault();
    setDropTrack(null);
    const id =
      event.dataTransfer.getData('application/x-ubfoldia-asset') ||
      event.dataTransfer.getData('text/plain');
    const asset = audioAssets.find((item) => item.id === id);
    if (!asset) {
      setNotice('只能把音频素材拖到音频轨');
      return;
    }
    const target = page.audioTracks.find((track) => track.id === trackId);
    if (target?.locked) {
      setNotice('音频轨已锁定，先解锁再插入');
      return;
    }
    const rect = rightRef.current?.getBoundingClientRect();
    const at = rect
      ? clamp(view.start + (event.clientX - rect.left) / cssPx, 0, PAGE_TIME_LIMIT)
      : time;
    onCommand({
      type: 'audio.add',
      pageId: page.id,
      assetId: asset.id,
      at: roundTime(at, 0.05),
      trackId,
    });
    setNotice('已放入「' + asset.name + '」');
  }

  function keyframeMarks(layer: Layer) {
    if (!layer.motion) return [];
    const marks: Array<{
      kind: 'rotation' | 'translate' | 'scale';
      at: number;
      label: string;
      title: string;
    }> = [];
    for (const key of layer.motion.rotation)
      marks.push({
        kind: 'rotation',
        at: layer.appearAt + layer.motion.delay + key.at,
        label: '旋转关键帧 ' + formatSeconds(layer.appearAt + layer.motion.delay + key.at),
        title: '旋转 ' + key.angle + '° @ ' + formatSeconds(key.at),
      });
    for (const key of layer.motion.translate)
      marks.push({
        kind: 'translate',
        at: layer.appearAt + layer.motion.delay + key.at,
        label: '位置关键帧 ' + formatSeconds(layer.appearAt + layer.motion.delay + key.at),
        title: '位置 ' + key.x + ', ' + key.y + ' @ ' + formatSeconds(key.at),
      });
    for (const key of layer.motion.scale)
      marks.push({
        kind: 'scale',
        at: layer.appearAt + layer.motion.delay + key.at,
        label: '缩放关键帧 ' + formatSeconds(layer.appearAt + layer.motion.delay + key.at),
        title: '缩放 ' + Math.round(key.value * 100) + '% @ ' + formatSeconds(key.at),
      });
    return marks;
  }

  const objectRange = (layer: Layer) => {
    const start = layer.appearAt;
    const end = layerClipEnd(page, layer, duration);
    return { start, end };
  };

  return (
    <section
      className={'page-timeline' + (playing ? ' previewing' : '')}
      aria-label="页内时间线"
      data-testid="page-timeline"
      onKeyDown={onTimelineKeyDown}
    >
      <header className="timeline-header">
        <div className="timeline-heading">
          <strong>页内时间线</strong>
          <span className={playing ? 'timeline-mode preview' : 'timeline-mode'}>
            {playing ? '播放中' : '编辑态'}
          </span>
        </div>
        <div className="timeline-clock" role="status" aria-live="off">
          {formatTimecode(time)} / {formatTimecode(duration)}
        </div>
        <div className="timeline-toolbar">
          <TimelineWindowControls
            time={time}
            duration={duration}
            playing={playing}
            toggle={() => {
              if (playing) setPlaying(false);
              else {
                if (time >= duration) onTime(0);
                setPlaying(true);
              }
            }}
            seek={seek}
          />
          <button
            type="button"
            className="timeline-play"
            data-testid="timeline-play"
            aria-label={playing ? '暂停预览' : '播放预览'}
            title={playing ? '暂停（空格）' : '播放（空格）'}
            onClick={() => {
              if (playing) setPlaying(false);
              else {
                if (time >= duration) onTime(0);
                setPlaying(true);
              }
            }}
          >
            {playing ? '❚❚' : '▶'}
          </button>
          <button type="button" onClick={fitTimeline} title="缩放以显示整页">
            适应整页
          </button>
          <button
            type="button"
            data-testid="timeline-add-object-track"
            onClick={() => addTrack('object')}
          >
            ＋ 对象轨
          </button>
          <button
            type="button"
            data-testid="timeline-add-audio-track"
            onClick={() => addTrack('audio')}
          >
            ＋ 音频轨
          </button>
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
            <span>音轨</span>
            <select
              aria-label="选择音轨"
              value={effectiveAudioTrackId}
              onChange={(event) => {
                setAudioTrackId(event.target.value);
                onSelectTrack(event.target.value);
              }}
            >
              {page.audioTracks.map((track, index) => (
                <option key={track.id} value={track.id}>
                  {audioTrackLabel(index)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            data-testid="timeline-insert-audio"
            disabled={!audioAssets.length}
            onClick={() => insertAudio()}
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

      <div className="timeline-workarea">
        <div className="timeline-main" ref={mainRef}>
          <div className="timeline-left">
            <div className="timeline-range-spacer">范围</div>
            <div className="timeline-ruler-spacer">轨道 / 时间</div>
            <div className="timeline-heads object" style={{ flexGrow: split, flexBasis: 0 }}>
              <div
                className="timeline-heads-inner"
                style={{ transform: 'translateY(' + -objectScroll + 'px)' }}
              >
                {page.objectTracks.map((track, index) => {
                  const number = page.objectTracks.length - index;
                  return (
                    <div
                      className={
                        'timeline-head-row' +
                        (activeTrackId === track.id ? ' active' : '') +
                        (track.visible ? '' : ' muted') +
                        (track.locked ? ' locked' : '')
                      }
                      style={{ height: objectRowHeight }}
                      key={track.id}
                      data-testid="timeline-object-track-head"
                      data-track-id={track.id}
                    >
                      <button
                        type="button"
                        className="timeline-track-select"
                        onClick={() => selectTrack(track.id)}
                        title={track.name + ' · 对象 ' + number}
                      >
                        <span className="timeline-track-index">对象 {number}</span>
                        <strong>{track.name}</strong>
                      </button>
                      <button
                        type="button"
                        className="timeline-track-toggle"
                        aria-label={(track.visible ? '隐藏' : '显示') + '对象轨 ' + number}
                        title={track.visible ? '隐藏整轨对象' : '显示整轨对象'}
                        onClick={() => patchTrack('object', track.id, { visible: !track.visible })}
                      >
                        {track.visible ? '◉' : '○'}
                      </button>
                      <button
                        type="button"
                        className="timeline-track-toggle"
                        aria-label={(track.locked ? '解锁' : '锁定') + '对象轨 ' + number}
                        title={track.locked ? '解锁轨道' : '锁定轨道'}
                        onClick={() => patchTrack('object', track.id, { locked: !track.locked })}
                      >
                        {track.locked ? '🔒' : '🔓'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="timeline-divider-spacer" style={{ height: DIVIDER_HEIGHT }} />
            <div className="timeline-heads audio" style={{ flexGrow: 1 - split, flexBasis: 0 }}>
              <div
                className="timeline-heads-inner"
                style={{ transform: 'translateY(' + -audioScroll + 'px)' }}
              >
                {page.audioTracks.map((track, index) => (
                  <div
                    className={
                      'timeline-head-row audio' +
                      (activeTrackId === track.id ? ' active' : '') +
                      (track.muted ? ' muted' : '') +
                      (track.locked ? ' locked' : '')
                    }
                    style={{ height: audioRowHeight }}
                    key={track.id}
                    data-testid="timeline-audio-track-head"
                    data-track-id={track.id}
                  >
                    <button
                      type="button"
                      className="timeline-track-select"
                      onClick={() => selectTrack(track.id)}
                      title={audioTrackLabel(index)}
                    >
                      <span className="timeline-track-index">{audioTrackLabel(index)}</span>
                      <strong>{track.name}</strong>
                    </button>
                    <button
                      type="button"
                      className="timeline-track-toggle"
                      aria-label={(track.muted ? '取消静音' : '静音') + '音频轨 ' + (index + 1)}
                      title={track.muted ? '取消静音' : '静音整轨'}
                      onClick={() => patchTrack('audio', track.id, { muted: !track.muted })}
                    >
                      {track.muted ? '🔇' : '♫'}
                    </button>
                    <button
                      type="button"
                      className="timeline-track-toggle"
                      aria-label={(track.locked ? '解锁' : '锁定') + '音频轨 ' + (index + 1)}
                      title={track.locked ? '解锁音频轨' : '锁定音频轨'}
                      onClick={() => patchTrack('audio', track.id, { locked: !track.locked })}
                    >
                      {track.locked ? '🔒' : '🔓'}
                    </button>
                    <button
                      type="button"
                      className="timeline-track-toggle"
                      aria-label={'在音频轨 ' + (index + 1) + ' 插入音频'}
                      title="把所选音频放到这条轨的播放头位置"
                      disabled={!audioAssets.length}
                      onClick={() => insertAudio(track.id)}
                    >
                      ＋
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="timeline-right" ref={rightRef}>
            <div className="timeline-range-row">
              <div
                className="timeline-range"
                ref={rangeRef}
                data-testid="timeline-range-horizontal"
                role="slider"
                tabIndex={0}
                aria-label="时间范围"
                aria-valuemin={0}
                aria-valuemax={duration}
                aria-valuenow={Number(view.start.toFixed(2))}
                aria-valuetext={formatSeconds(view.start) + ' 至 ' + formatSeconds(view.end)}
                onKeyDown={(event) => {
                  const step = (view.end - view.start) * (event.shiftKey ? 0.5 : 0.1);
                  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                    event.preventDefault();
                    const direction = event.key === 'ArrowRight' ? 1 : -1;
                    const start = clamp(view.start + direction * step, 0, duration - span);
                    setView({ start, end: start + span });
                  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                    event.preventDefault();
                    const delta = event.key === 'ArrowDown' ? step : -step;
                    setView({
                      start: view.start,
                      end: clamp(view.end + delta, view.start + 0.5, duration),
                    });
                  }
                }}
              >
                <div className="timeline-range-track">
                  <div
                    className="timeline-range-thumb"
                    style={{
                      left: (view.start / duration) * 100 + '%',
                      width: ((view.end - view.start) / duration) * 100 + '%',
                    }}
                    onPointerDown={(event) => beginRangeDrag(event, 'pan')}
                  >
                    <span
                      className="timeline-range-handle start"
                      role="button"
                      aria-label="时间范围起点"
                      onPointerDown={(event) => beginRangeDrag(event, 'left')}
                    />
                    <span
                      className="timeline-range-handle end"
                      role="button"
                      aria-label="时间范围终点"
                      onPointerDown={(event) => beginRangeDrag(event, 'right')}
                    />
                    <span
                      className="timeline-range-playhead"
                      style={{ left: (time / duration) * 100 + '%' }}
                    />
                  </div>
                </div>
              </div>
            </div>
            <div
              className="timeline-ruler"
              data-testid="timeline-ruler"
              role="slider"
              tabIndex={0}
              aria-label="播放头"
              aria-valuemin={0}
              aria-valuemax={duration}
              aria-valuenow={Number(time.toFixed(2))}
              aria-valuetext={formatTimecode(time)}
              onPointerDown={beginScrub}
            >
              {ticks.map((tick) => (
                <span
                  key={tick}
                  className="timeline-tick"
                  style={{ left: (tick - view.start) * cssPx }}
                >
                  {formatSeconds(tick)}
                </span>
              ))}
              {withinView && (
                <span
                  className="timeline-playhead-handle"
                  style={{ left: currentX }}
                  aria-hidden="true"
                />
              )}
            </div>

            <div
              className="timeline-group object"
              data-testid="timeline-object-group"
              ref={objectGroupRef}
              style={{ flexGrow: split, flexBasis: 0 }}
              onWheel={(event) => {
                setObjectScroll((value) => clampScroll('object', value + event.deltaY));
              }}
            >
              <div
                className="timeline-rows"
                style={{ transform: 'translateY(' + -objectScroll + 'px)' }}
              >
                {page.objectTracks.map((track) => (
                  <div
                    className={'timeline-row' + (track.locked ? ' locked' : '')}
                    style={{ height: objectRowHeight }}
                    key={track.id}
                    data-testid="timeline-object-track"
                    data-track-id={track.id}
                  >
                    {layersOnTrack(page, track.id).map((layer) => {
                      const range = objectRange(layer);
                      const active =
                        draft?.kind === 'layer' && draft.id === layer.id ? draft : null;
                      const start = active ? active.start : range.start;
                      const end = active ? active.end : range.end;
                      const left = (start - view.start) * cssPx;
                      const clipWidth = Math.max(12, (end - start) * cssPx);
                      const selected = selection?.kind === 'layer' && selection.id === layer.id;
                      const marks = keyframeMarks(layer);
                      return (
                        <Fragment key={layer.id}>
                          <div
                            role="button"
                            tabIndex={0}
                            className={
                              'timeline-clip object-clip' +
                              (selected ? ' selected' : '') +
                              (track.visible ? '' : ' muted') +
                              (track.locked ? ' locked' : '')
                            }
                            data-testid="timeline-object-clip"
                            data-layer-id={layer.id}
                            aria-label={
                              '图层 ' +
                              layer.name +
                              '，从 ' +
                              formatSeconds(start) +
                              ' 到 ' +
                              formatSeconds(end)
                            }
                            style={{ left, width: clipWidth }}
                            onPointerDown={(event) =>
                              beginGesture(event, 'layer', layer.id, 'move')
                            }
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                selectLayerClip(layer);
                              }
                            }}
                          >
                            <span
                              className="timeline-clip-handle start"
                              aria-hidden="true"
                              onPointerDown={(event) =>
                                beginGesture(event, 'layer', layer.id, 'trim-start')
                              }
                            />
                            <span
                              className="timeline-clip-handle end"
                              aria-hidden="true"
                              onPointerDown={(event) =>
                                beginGesture(event, 'layer', layer.id, 'trim-end')
                              }
                            />
                            <span className="timeline-clip-label">{layer.name}</span>
                            <span className="timeline-clip-time">
                              {formatSeconds(start)} – {formatSeconds(end)}
                            </span>
                            {layer.duration === null && (
                              <span className="timeline-clip-badge">直到页尾</span>
                            )}
                          </div>
                          {marks.map((mark, markIndex) => (
                            <button
                              key={mark.kind + '-' + mark.at + '-' + markIndex}
                              type="button"
                              className={'timeline-keyframe ' + mark.kind}
                              data-testid="timeline-keyframe"
                              data-keyframe-kind={mark.kind}
                              aria-label={mark.label}
                              title={mark.title}
                              style={{ left: (mark.at - view.start) * cssPx }}
                              onPointerDown={(event) => event.stopPropagation()}
                              onClick={() => {
                                selectLayerClip(layer);
                                seek(mark.at);
                              }}
                            />
                          ))}
                        </Fragment>
                      );
                    })}
                  </div>
                ))}
              </div>
              <VerticalRange
                label="对象轨范围"
                testId="timeline-vbar-object"
                rows={page.objectTracks.length}
                rowHeight={objectRowHeight}
                scroll={objectScroll}
                onScroll={(value) => setObjectScroll(clampScroll('object', value))}
                onRowHeight={setObjectRowHeight}
              />
            </div>
            <div
              className="timeline-divider"
              role="separator"
              aria-orientation="horizontal"
              aria-label="对象与音频轨组高度分界"
              data-testid="timeline-divider"
              tabIndex={0}
              style={{ height: DIVIDER_HEIGHT }}
              onPointerDown={beginDivider}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                event.preventDefault();
                setSplit((value) => clamp(value + (event.key === 'ArrowDown' ? 2 : -2), 18, 82));
              }}
            />
            <div
              className="timeline-group audio"
              data-testid="timeline-audio-group"
              ref={audioGroupRef}
              style={{ flexGrow: 1 - split, flexBasis: 0 }}
              onWheel={(event) => {
                setAudioScroll((value) => clampScroll('audio', value + event.deltaY));
              }}
            >
              <div
                className="timeline-rows"
                style={{ transform: 'translateY(' + -audioScroll + 'px)' }}
              >
                {page.audioTracks.map((track, trackIndex) => (
                  <div
                    className={
                      'timeline-row audio' +
                      (track.muted ? ' muted' : '') +
                      (track.locked ? ' locked' : '') +
                      (dropTrack === track.id ? ' drop-target' : '')
                    }
                    style={{ height: audioRowHeight }}
                    key={track.id}
                    data-testid="timeline-audio-track"
                    data-track-id={track.id}
                    onDragOver={(event) => allowAudioDrop(event, track.id)}
                    onDragLeave={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node))
                        setDropTrack(null);
                    }}
                    onDrop={(event) => dropAudio(event, track.id)}
                  >
                    {page.audioClips
                      .filter((clip) => clip.trackId === track.id)
                      .map((clip) => {
                        const asset = project.assets.find((item) => item.id === clip.assetId);
                        const active =
                          draft?.kind === 'audio' && draft.id === clip.id ? draft : null;
                        const start = active ? active.start : clip.startAt;
                        const end = active ? active.end : clip.startAt + clip.duration;
                        const selected = selection?.kind === 'audio' && selection.id === clip.id;
                        return (
                          <div
                            role="button"
                            tabIndex={0}
                            className={
                              'timeline-clip audio-clip' +
                              (selected ? ' selected' : '') +
                              (track.muted ? ' muted' : '')
                            }
                            data-testid="timeline-audio-clip"
                            data-track-id={track.id}
                            data-clip-id={clip.id}
                            aria-label={
                              audioTrackLabel(trackIndex) +
                              ' ' +
                              (asset?.name ?? '缺失素材') +
                              '，从 ' +
                              formatSeconds(start)
                            }
                            style={{
                              left: (start - view.start) * cssPx,
                              width: Math.max(14, (end - start) * cssPx),
                            }}
                            onPointerDown={(event) => beginGesture(event, 'audio', clip.id, 'move')}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                selectAudioClip(clip);
                              }
                            }}
                          >
                            <span
                              className="timeline-clip-handle start"
                              aria-hidden="true"
                              onPointerDown={(event) =>
                                beginGesture(event, 'audio', clip.id, 'trim-start')
                              }
                            />
                            <span
                              className="timeline-clip-handle end"
                              aria-hidden="true"
                              onPointerDown={(event) =>
                                beginGesture(event, 'audio', clip.id, 'trim-end')
                              }
                            />
                            <span className="timeline-clip-label">
                              {asset ? asset.name : '⚠ 素材缺失'}
                              {clip.loop ? ' ↻' : ''}
                              {clip.untilPageExit ? ' · 到页尾' : ''}
                            </span>
                            <span className="timeline-clip-time">
                              {formatSeconds(start)} – {formatSeconds(end)}
                            </span>
                          </div>
                        );
                      })}
                    {!page.audioClips.some((clip) => clip.trackId === track.id) && (
                      <span className="timeline-lane-empty">拖入音频，或用右侧「＋」插入</span>
                    )}
                  </div>
                ))}
              </div>
              <VerticalRange
                label="音频轨范围"
                testId="timeline-vbar-audio"
                rows={page.audioTracks.length}
                rowHeight={audioRowHeight}
                scroll={audioScroll}
                onScroll={(value) => setAudioScroll(clampScroll('audio', value))}
                onRowHeight={setAudioRowHeight}
              />
            </div>
            {withinView && (
              <span
                className="timeline-playhead"
                data-testid="timeline-playhead"
                style={{ left: currentX }}
                aria-hidden="true"
              />
            )}
          </div>
        </div>

        <aside className="timeline-controls" aria-label="时间线属性">
          {selection?.kind === 'layer' && selectedLayer ? (
            <LayerTimelineControls
              layer={selectedLayer}
              time={time}
              extent={duration}
              trackName={
                page.objectTracks.find((track) => track.id === selectedLayer.trackId)?.name ??
                '对象轨'
              }
              locked={Boolean(
                page.objectTracks.find((track) => track.id === selectedLayer.trackId)?.locked,
              )}
              onPatch={(patch) =>
                onCommand({
                  type: 'layer.patch',
                  pageId: page.id,
                  layerId: selectedLayer.id,
                  patch,
                })
              }
              onSeek={seek}
              onNotice={setNotice}
              onDelete={() => {
                onCommand({ type: 'layer.delete', pageId: page.id, layerId: selectedLayer.id });
                onSelectLayer('');
                setSelection(null);
              }}
            />
          ) : selection?.kind === 'audio' && selectedAudio ? (
            <AudioClipControls
              clip={selectedAudio}
              trackName={
                selectedAudioTrack
                  ? audioTrackLabel(page.audioTracks.indexOf(selectedAudioTrack))
                  : '音频轨'
              }
              assetName={selectedAudioAsset?.name ?? '⚠ 素材缺失'}
              muted={Boolean(selectedAudioTrack?.muted)}
              locked={Boolean(selectedAudioTrack?.locked)}
              onPatch={(patch) =>
                onCommand({
                  type: 'audio.patch',
                  pageId: page.id,
                  clipId: selectedAudio.id,
                  patch,
                })
              }
              onRemove={() => {
                onCommand({ type: 'audio.delete', pageId: page.id, clipId: selectedAudio.id });
                setSelection(null);
              }}
              onPlay={onPlay}
              onStop={onStop}
            />
          ) : (
            <div className="timeline-controls-empty">
              <strong>选择对象或音频片段</strong>
              <p>
                拖动片段中部移动，拖动两端裁剪；上下拖到另一条轨可调整前后层级。轨道头可锁轨、隐藏或静音。
              </p>
            </div>
          )}
          <details className="timeline-shortcuts">
            <summary>键盘快捷键</summary>
            <ul>
              <li>空格：播放 / 暂停预览</li>
              <li>← / →：播放头 0.1 秒；Shift 为 1 秒</li>
              <li>Alt + ← / →：移动选中的片段</li>
              <li>Home / End：跳到页首 / 页尾</li>
              <li>Delete / Backspace：删除选中的片段</li>
              <li>Esc：停止播放</li>
            </ul>
          </details>
        </aside>
      </div>
    </section>
  );
}
