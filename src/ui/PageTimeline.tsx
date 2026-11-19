import { scrubTimeline } from './scrubTimeline';
import { TimelineWindowContext, TimelineWindowControls } from './TimelineWindowControls';
import { createPortal } from 'react-dom';
import { Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import type { AudioClip, Command, Layer, Motion, Page, Project } from '../core/project';
import { PAGE_TIME_LIMIT } from '../core/project';
import {
  audioTrackGap,
  canDeleteTimelineTrack,
  layerClipEnd,
  layersOnTrack,
  MIN_CLIP_SECONDS,
  pageExtent,
  trackGap,
} from '../core/timeline-model';
import { DEFAULT_PIVOT, motionLocalTimeAt, sampleMotion } from '../core/timeline';
import { Field } from './RibbonControls';
import { playTimelineSound } from './timeline-sound';
import { TimelineWaveform } from './TimelineWaveform';
import { snapEdges } from './timeline-snap';
import { uniformShift } from './timeline-move';
import { assetURL } from './api';
import type { ClipRef } from '../core/timeline-model';
import {
  clipGroupId,
  clipLocked,
  clipRefKey,
  findClip,
  groupMembers,
  roundMilliseconds,
} from '../core/timeline-model';
import {
  captureClipboard,
  planClipboardPaste,
  pasteRefusalMessage,
} from '../core/timeline-clipboard';
import type { TimelineClipboard } from '../core/timeline-clipboard';

type LayerPatch = Partial<Omit<Layer, 'id' | 'type'>>;
type TrackFamily = 'object' | 'audio';
type NoticePoint = { x: number; y: number };
type TimelineMessage = NoticePoint & { doc: Document; text: string };

function FloatingNotice({ message }: { message: TimelineMessage }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const viewport = message.doc.documentElement;
    const left = clamp(message.x + 12, 4, viewport.clientWidth - el.offsetWidth - 4);
    const below = message.y + 16;
    const top =
      below + el.offsetHeight + 4 <= viewport.clientHeight
        ? below
        : Math.max(4, message.y - el.offsetHeight - 8);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }, [message]);
  return createPortal(
    <div className="timeline-notice" ref={ref} role="status">
      {message.text}
    </div>,
    message.doc.body,
  );
}

function TrackArrows({
  label,
  index,
  count,
  locked,
  move,
}: {
  label: string;
  index: number;
  count: number;
  locked: boolean;
  move: (index: number) => void;
}) {
  return (
    <span className="timeline-track-arrows">
      {([-1, 1] as const).map((step) => {
        const action = step === -1 ? '上移一层' : '下移一层';
        return (
          <button
            type="button"
            key={step}
            title={action}
            aria-label={label + ' ' + action}
            disabled={locked || index + step < 0 || index + step >= count}
            onClick={() => move(index + step)}
          >
            <svg width="10" height="8" viewBox="0 0 10 8" aria-hidden="true">
              <path
                d={step === -1 ? 'M1.5 6 5 2.5 8.5 6' : 'M1.5 2 5 5.5 8.5 2'}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              />
            </svg>
          </button>
        );
      })}
    </span>
  );
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function finite(value: number, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function roundTime(value: number, step = 0.001) {
  return Math.round(value / step) * step;
}

/** Millisecond-precise seconds for labels; whole seconds stay short ("5s"). */
function formatSeconds(value: number) {
  const rounded = Math.round(finite(value) * 1000) / 1000;
  return rounded + 's';
}

function formatTimecode(value: number) {
  const totalMs = Math.max(0, Math.round(finite(value) * 1000));
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const seconds = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return (
    [hours, minutes, seconds].map((value) => String(value).padStart(2, '0')).join(':') +
    '.' +
    String(ms).padStart(3, '0')
  );
}
function parseTimecode(value: string) {
  const input = value.trim();
  if (/^\d+(\.\d{1,3})?$/.test(input)) return Number(input);
  const match = input.match(/^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/);
  if (!match) return null;
  return (
    Number(match[1]) * 3600 +
    Number(match[2]) * 60 +
    Number(match[3]) +
    Number((match[4] ?? '').padEnd(3, '0')) / 1000
  );
}

function percent(value: number) {
  return Math.round(finite(value) * 1000) / 10;
}

/**
 * Major label step. 88 px keeps "4s"-style labels apart and, at the default
 * fit-to-page zoom, lands on one label per second with four 200 ms short lines
 * between them (the design sample is five equal divisions).
 */
function chooseTickStep(pxPerSecond: number) {
  for (const step of [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300])
    if (step * pxPerSecond >= 88) return step;
  return 600;
}

const MIN_EXTENT_SECONDS = 6;
const RANGE_BAR_HEIGHT = 26;
const RULER_HEIGHT = 28;
const DIVIDER_HEIGHT = 7;

function timelineExtent(project: Project, page: Page) {
  let end = pageExtent(page, page.minimumDuration ?? MIN_EXTENT_SECONDS);
  for (const track of [page.music, page.voice]) {
    if (!track) continue;
    const duration = project.assets.find((asset) => asset.id === track.assetId)?.duration;
    end = Math.max(end, track.startAt + (typeof duration === 'number' ? duration : 3));
  }
  return Math.min(PAGE_TIME_LIMIT, page.minimumDuration ? end : Math.ceil(end * 2) / 2);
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

/**
 * Space plays or pauses the page timeline. It is a document-level shortcut, so
 * it must keep native space semantics on form controls, buttons, menus and
 * dialogs — including dialogs that only share the backdrop class.
 */
function isPlaybackSpace(event: KeyboardEvent, doc: Document) {
  if (event.key !== ' ' && event.key !== 'Spacebar') return false;
  if (event.defaultPrevented || event.isComposing) return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  const target = event.target as Element | null;
  const element = target && typeof target.closest === 'function' ? (target as HTMLElement) : null;
  if (element) {
    if (isTyping(element)) return false;
    if (
      element.closest(
        'button, [role="button"]:not(.timeline-clip), a[href], summary, [role="menu"], [role="menubar"], [role="listbox"], [role="dialog"], [role="alertdialog"], [aria-modal="true"]',
      )
    )
      return false;
  }
  return !doc.querySelector('.modal-backdrop');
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
    const at = clamp(roundMilliseconds(key.at), 0, duration);
    const previous = result[result.length - 1];
    // Same millisecond means the same keyframe; finer differences stay distinct.
    if (previous && Math.abs(previous.at - at) < 0.0005) result[result.length - 1] = { ...key, at };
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
    const at = clamp(roundMilliseconds(key.at), 0, duration);
    const previous = result[result.length - 1];
    if (previous && Math.abs(previous.at - at) < 0.0005) result[result.length - 1] = { ...key, at };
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
    const at = clamp(roundMilliseconds(key.at), 0, duration);
    const value = clamp(key.value, 0.01, 100);
    const previous = result[result.length - 1];
    if (previous && Math.abs(previous.at - at) < 0.0005)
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
  step = 0.001,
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
      <p className="help">开启位置关键帧后，拖动画布上的对象会在播放头处写入动画。</p>
    </section>
  );
}

export function LayerTimelineControls({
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
  // Page time -> motion-local second (delay included); null means the playhead sits
  // outside the motion window, so no keyframe can be written here.
  const localTime = motion ? motionLocalTimeAt(layer, time) : null;

  function commitMotion(next: Motion | null) {
    onPatch({ motion: next ? normalizeMotion(next) : null });
  }

  function addKeyframe(kind: 'rotation' | 'translate' | 'scale') {
    if (motion && motionLocalTimeAt(layer, time) === null) {
      onNotice('播放头不在运动窗口内，先移到片段运动时段');
      return;
    }
    const base = motion ?? blankMotion();
    const at = clamp(roundMilliseconds(time - layer.appearAt - base.delay), 0, base.duration);
    const existing =
      kind === 'rotation' ? base.rotation : kind === 'translate' ? base.translate : base.scale;
    if (existing.some((key) => Math.abs(key.at - at) < 0.0005)) {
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
              appearAt: clamp(roundTime(finite(Number(value)), 0.001), 0, PAGE_TIME_LIMIT),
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
              duration: clamp(roundTime(finite(Number(value)), 0.001), 0.1, PAGE_TIME_LIMIT),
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
              {localTime === null
                ? '播放头不在运动窗口内，先移到片段运动时段再添加关键帧。'
                : '播放头在运动内 ' +
                  localTime.toFixed(3) +
                  ' 秒；关键帧之间线性过渡，结束保持末帧。'}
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
  refs: ClipRef[];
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

export function AudioClipControls({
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
          onPatch({ startAt: clamp(roundTime(finite(Number(value)), 0.001), 0, PAGE_TIME_LIMIT) })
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
          onPatch({
            duration: clamp(roundTime(finite(Number(value)), 0.001), 0.1, PAGE_TIME_LIMIT),
          })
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
          onPatch({ offset: clamp(roundTime(finite(Number(value)), 0.001), 0, PAGE_TIME_LIMIT) })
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

function TrackLock({ locked }: { locked: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="7" width="9" height="7" rx="1.5" />
      <path d={locked ? 'M5 7V5a3 3 0 0 1 6 0v2' : 'M5 7V5a3 3 0 0 1 5.8-1'} />
    </svg>
  );
}

type MenuAction = { label: string; disabled?: boolean; run: () => void };
type TimelineMenu = { doc: Document; x: number; y: number; actions: MenuAction[] };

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
  const [view, setView] = useState({ start: 0, end: 300 });
  const [rangeExtent, setRangeExtent] = useState(0);
  const editingEnd = Math.max(duration, rangeExtent, view.end, time);
  const [width, setWidth] = useState(640);
  const [playing, setPlaying] = useState(false);
  const timelineWindow = useContext(TimelineWindowContext);
  const timelineDetached = Boolean(timelineWindow?.detached);
  const [selection, setSelection] = useState<TimelineSelection>(
    selectedLayerId ? { kind: 'layer', id: selectedLayerId } : null,
  );
  const [selectedRefs, setSelectedRefs] = useState<ClipRef[]>(
    selectedLayerId ? [{ kind: 'layer', id: selectedLayerId }] : [],
  );
  const [clipboard, setClipboard] = useState<TimelineClipboard | null>(null);
  const [objectViewportHeight, setObjectViewportHeight] = useState(0);
  const [objectRowHeight, setObjectRowHeight] = useState(34);
  const [audioRowHeight, setAudioRowHeight] = useState(34);
  const [objectScroll, setObjectScroll] = useState(0);
  const objectOverflow = Math.max(
    0,
    page.objectTracks.length * objectRowHeight - objectViewportHeight,
  );
  const objectBottomOffset = Math.min(objectScroll, objectOverflow);
  const [audioScroll, setAudioScroll] = useState(0);
  const [split, setSplit] = useState(0.5);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [snapGuide, setSnapGuide] = useState<number | null>(null);
  const [settingsMenu, setSettingsMenu] = useState<{
    doc: Document;
    left: number;
    top: number;
  } | null>(null);
  const [showNames, setShowNames] = useState(true);
  const [showMarkers, setShowMarkers] = useState(true);
  const [editingMarker, setEditingMarker] = useState<{
    id: string;
    label: string;
    color: string;
    note: string;
  } | null>(null);
  const [showThumbnails, setShowThumbnails] = useState(false);
  const [showWaveforms, setShowWaveforms] = useState(false);
  const [durationDraft, setDurationDraft] = useState<string | null>(null);
  const [clockDraft, setClockDraft] = useState(formatTimecode(time));
  const [menu, setMenu] = useState<TimelineMenu | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
    };
    (
      menuRef.current?.querySelector<HTMLButtonElement>('button:enabled') ?? menuRef.current
    )?.focus();
    menu.doc.addEventListener('pointerdown', close, true);
    return () => menu.doc.removeEventListener('pointerdown', close, true);
  }, [menu]);
  const settingsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!settingsMenu) return;
    const close = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if (settingsRef.current?.contains(target)) return;
      if (target.closest('[data-testid="timeline-settings"]')) return;
      setSettingsMenu(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSettingsMenu(null);
    };
    settingsMenu.doc.addEventListener('pointerdown', close, true);
    settingsMenu.doc.addEventListener('keydown', escape, true);
    return () => {
      settingsMenu.doc.removeEventListener('pointerdown', close, true);
      settingsMenu.doc.removeEventListener('keydown', escape, true);
    };
  }, [settingsMenu]);
  const [notice, showNotice] = useState<TimelineMessage | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{
    pageId: string;
    group: TrackFamily;
    trackId: string;
    label: string;
    count: number;
  } | null>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (pendingDelete && !deleteDialog.current?.open) deleteDialog.current?.showModal();
  }, [pendingDelete]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const held = useRef(false);
  const pointerAnchor = useRef<NoticePoint | null>(null);
  const skipHeadClick = useRef(false);
  const [insertLine, setInsertLine] = useState<{ id: string; after: boolean } | null>(null);
  const [dropTrack, setDropTrack] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  // Last layer id this panel reported upward; suppresses the parent's echo so a
  // multi-selection survives the round trip through `selectedLayerId`.
  const reportedLayerRef = useRef(selectedLayerId);
  const objectGroupRef = useRef<HTMLDivElement>(null);
  const audioGroupRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const rangeRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLElement>(null);
  function setNotice(text: string) {
    const root = rootRef.current;
    if (!text || !root) {
      showNotice(null);
      return;
    }
    const doc = root.ownerDocument;
    const anchor =
      doc.activeElement && root.contains(doc.activeElement) && doc.activeElement !== root
        ? doc.activeElement
        : (root.querySelector('.timeline-clip.selected') ?? root);
    const rect = anchor.getBoundingClientRect();
    showNotice({ doc, text, ...(pointerAnchor.current ?? { x: rect.left, y: rect.bottom }) });
  }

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
  const minorStep = tickStep / 5;
  const minorTicks: number[] = [];
  if (minorStep * cssPx >= 7) {
    for (
      let index = Math.ceil(view.start / minorStep);
      index * minorStep <= view.end + 1e-9;
      index += 1
    )
      if (index % 5 !== 0) minorTicks.push(index * minorStep);
  }
  const currentX = (time - view.start) * cssPx;
  const withinView = currentX >= -1 && currentX <= width + 1;

  const selectedLayer = page.layers.find((layer) => layer.id === selectedLayerId);
  const selectedAudio =
    selection?.kind === 'audio'
      ? page.audioClips.find((clip) => clip.id === selection.id)
      : undefined;
  const activeTrackId =
    selection?.kind === 'layer'
      ? selectedLayer?.trackId
      : selection?.kind === 'audio'
        ? selectedAudio?.trackId
        : selectedTrackId;
  useEffect(() => {
    const element = rightRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.max(200, entry.contentRect.width));
      setObjectViewportHeight(objectGroupRef.current?.clientHeight ?? 0);
    });
    observer.observe(element);
    if (objectGroupRef.current) observer.observe(objectGroupRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setRangeExtent(0);
    setPendingDelete(null);
    showNotice(null);
    setDurationDraft(null);
    setView({ start: 0, end: 300 });
    setPlaying(false);
    setSelection(null);
    setDraft(null);
    setObjectScroll(0);
    setAudioScroll(0);
  }, [page.id]);

  // When the page grows while the view is still fully zoomed out, follow it.
  const previousDuration = useRef(duration);
  useEffect(() => {
    if (duration < previousDuration.current && view.end === previousDuration.current) {
      const span = Math.min(view.end - view.start, duration);
      setView({ start: duration - span, end: duration });
    } else if (Math.abs(view.end - previousDuration.current) < 0.01 && duration > view.end)
      setView((current) => ({ ...current, end: duration }));
    previousDuration.current = duration;
  }, [duration]);

  useEffect(() => {
    if (selectedLayerId === reportedLayerRef.current) return;
    reportedLayerRef.current = selectedLayerId;
    if (selectedLayerId) {
      setSelection({ kind: 'layer', id: selectedLayerId });
      const groupId = page.layers.find((layer) => layer.id === selectedLayerId)?.groupId;
      const members = groupId
        ? groupMembers(page, groupId)
        : [{ kind: 'layer' as const, id: selectedLayerId }];
      setSelectedRefs(members);
    } else setSelection((current) => (current?.kind === 'layer' ? null : current));
    // Every unchanged `page.layers` render must not reset a multi-selection, so the
    // effect only follows a real change of the parent's layer id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLayerId]);

  useEffect(() => {
    if (selection?.kind === 'layer' && !page.layers.some((layer) => layer.id === selection.id))
      setSelection(null);
    if (selection?.kind === 'audio' && !page.audioClips.some((clip) => clip.id === selection.id))
      setSelection(null);
  }, [page.layers, page.audioClips, selection]);

  useEffect(() => {
    if (!notice || held.current) return;
    const timer = setTimeout(() => showNotice(null), 2100);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => setClockDraft(formatTimecode(time)), [time]);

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
    const position = clamp(roundMilliseconds(next), 0, PAGE_TIME_LIMIT);
    onTime(position);
    if (position > view.end)
      setView((current) =>
        position > current.end
          ? { start: position - (current.end - current.start), end: position }
          : current,
      );
  }

  /** Report the layer the canvas/inspector should follow without re-syncing back. */
  function reportLayer(layerId: string) {
    reportedLayerRef.current = layerId;
    onSelectLayer(layerId);
  }

  function fitTimeline() {
    setRangeExtent(0);
    setView({ start: 0, end: duration });
  }

  function togglePlay() {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (time >= duration) onTime(0);
    setPlaying(true);
  }

  // The panel lives in the main window or in the detached window, and the canvas
  // sits outside it: listen on both documents so one Space press toggles playback
  // wherever focus is. `isPlaybackSpace` keeps Space native elsewhere.
  const togglePlayRef = useRef(togglePlay);
  useEffect(() => {
    togglePlayRef.current = togglePlay;
  });
  useEffect(() => {
    const section = rootRef.current;
    const documents = new Set<Document>();
    if (typeof document !== 'undefined') documents.add(document);
    if (section?.ownerDocument) documents.add(section.ownerDocument);
    const handle = (event: KeyboardEvent) => {
      const doc = event.currentTarget as Document;
      if (!isPlaybackSpace(event, doc)) return;
      // One press, one toggle: holding Space must not strobe playback, and the
      // page must not scroll while it is held.
      event.preventDefault();
      if (event.repeat) return;
      togglePlayRef.current();
    };
    documents.forEach((doc) => doc.addEventListener('keydown', handle));
    return () => documents.forEach((doc) => doc.removeEventListener('keydown', handle));
  }, [timelineDetached]);

  /**
   * A horizontal drag on the clock browses time; typing stays the precise entry.
   * The input keeps its caret path by focusing only when the pointer did not move.
   */
  function beginClockScrub(event: ReactPointerEvent<HTMLInputElement>) {
    if (event.button !== 0) return;
    const input = event.currentTarget;
    const inputWindow = input.ownerDocument.defaultView ?? window;
    event.preventDefault();
    const startX = event.clientX;
    const origin = time;
    let scrubbed = false;
    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      if (!scrubbed && Math.abs(dx) < 3) return;
      scrubbed = true;
      seek(origin + dx * (moveEvent.shiftKey ? 0.1 : 0.01));
    };
    const end = () => {
      inputWindow.removeEventListener('pointermove', move);
      inputWindow.removeEventListener('pointerup', end);
      inputWindow.removeEventListener('pointercancel', end);
      if (!scrubbed) {
        input.focus();
        input.select();
      }
    };
    inputWindow.addEventListener('pointermove', move);
    inputWindow.addEventListener('pointerup', end);
    inputWindow.addEventListener('pointercancel', end);
  }

  function expandGroups(refs: ClipRef[]) {
    const expanded = new Map<string, ClipRef>();
    for (const ref of refs) {
      const groupId = clipGroupId(page, ref);
      const members = groupId ? groupMembers(page, groupId) : [ref];
      for (const member of members) expanded.set(clipRefKey(member), member);
    }
    return [...expanded.values()];
  }

  function selectRef(ref: ClipRef, additive = false) {
    const members = expandGroups([ref]);
    const currentKeys = new Set(selectedRefs.map(clipRefKey));
    let next = members;
    if (additive) {
      const memberKeys = new Set(members.map(clipRefKey));
      next = members.every((member) => currentKeys.has(clipRefKey(member)))
        ? selectedRefs.filter((item) => !memberKeys.has(clipRefKey(item)))
        : expandGroups([...selectedRefs, ...members]);
    }
    setSelectedRefs(next);
    if (ref.kind === 'layer') {
      const layer = page.layers.find((item) => item.id === ref.id);
      if (layer) {
        setSelection(ref);
        onSelectTrack(layer.trackId);
        reportLayer(layer.id);
      }
    } else {
      const clip = page.audioClips.find((item) => item.id === ref.id);
      if (clip) {
        setSelection(ref);
        onSelectTrack(clip.trackId);
        reportLayer('');
      }
    }
    setNotice('');
    return next;
  }

  function selectLayerClip(layer: Layer, additive = false) {
    selectRef({ kind: 'layer', id: layer.id }, additive);
  }

  function selectAudioClip(clip: AudioClip, additive = false) {
    selectRef({ kind: 'audio', id: clip.id }, additive);
  }

  function selectTrack(trackId: string) {
    setSelection(null);
    setSelectedRefs([]);
    onSelectTrack(trackId);
    reportLayer('');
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

  function reorderTrack(group: TrackFamily, trackId: string, toIndex: number) {
    const tracks = group === 'object' ? page.objectTracks : page.audioTracks;
    const index = tracks.findIndex((track) => track.id === trackId);
    if (
      index < 0 ||
      tracks[index].locked ||
      index === toIndex ||
      toIndex < 0 ||
      toIndex >= tracks.length
    )
      return;
    onCommand({ type: 'track.reorder', pageId: page.id, group, trackId, toIndex });
  }

  function renameField(group: TrackFamily, track: { id: string; name: string }) {
    return (
      <input
        autoFocus
        aria-label="轨道名称"
        style={{ flex: 1, minWidth: 0, width: 0 }}
        defaultValue={track.name}
        maxLength={300}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            e.currentTarget.value = track.name;
            e.currentTarget.blur();
          }
        }}
        onBlur={(e) => {
          const name = e.currentTarget.value.trim();
          setRenaming(null);
          if (name && name !== track.name) patchTrack(group, track.id, { name });
        }}
      />
    );
  }

  function dragHead(group: TrackFamily, id: string, locked: boolean) {
    return {
      draggable: false,
      onClick() {
        if (!skipHeadClick.current) selectTrack(id);
      },
      onPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
        if (event.button !== 0) return;
        skipHeadClick.current = false;
        if (locked) return;
        const button = event.currentTarget;
        const doc = button.ownerDocument;
        const pointer = event.pointerId;
        const start = event.clientY;
        const tracks = group === 'object' ? page.objectTracks : page.audioTracks;
        const from = tracks.findIndex((t) => t.id === id);
        const groupHeads = button.closest('.timeline-heads');
        function targetAt(e: PointerEvent) {
          const row = doc
            .elementFromPoint(e.clientX, e.clientY)
            ?.closest<HTMLElement>('.timeline-head-row');
          if (!row || !groupHeads?.contains(row)) return null;
          const index = tracks.findIndex((t) => t.id === row.dataset.trackId);
          if (index < 0 || index === from) return null;
          const rect = row.getBoundingClientRect();
          const offset = e.clientY - rect.top - rect.height / 2;
          const after = Math.abs(offset) <= 3 ? index > from : offset > 0;
          return { id: tracks[index].id, after, to: index + Number(after) - Number(index > from) };
        }
        function move(e: PointerEvent) {
          if (e.pointerId !== pointer) return;
          if (!skipHeadClick.current && Math.abs(e.clientY - start) < 4) return;
          skipHeadClick.current = true;
          setInsertLine(targetAt(e));
        }
        function finish(e: PointerEvent) {
          if (e.pointerId !== pointer) return;
          const target = e.type === 'pointerup' && skipHeadClick.current ? targetAt(e) : null;
          button.removeEventListener('pointermove', move);
          button.removeEventListener('pointerup', finish);
          button.removeEventListener('lostpointercapture', finish);
          setInsertLine(null);
          if (target) reorderTrack(group, id, target.to);
        }
        button.setPointerCapture(pointer);
        button.addEventListener('pointermove', move);
        button.addEventListener('pointerup', finish);
        button.addEventListener('lostpointercapture', finish);
      },
    };
  }

  function deleteSelection(refs = expandGroups(selectedRefs), cut = false) {
    if (!refs.length) return;
    const locked = refs.find((ref) => clipLocked(page, ref));
    if (locked) {
      setNotice('所在轨道已锁定：' + trackLabelOf(locked));
      return;
    }
    if (cut) {
      const payload = captureClipboard(page, project.id, refs);
      if (!payload) return;
      setClipboard(payload);
    }
    onCommand({ type: 'clips.delete', pageId: page.id, clips: refs });
    setSelectedRefs([]);
    setSelection(null);
    reportLayer('');
  }

  /**
   * Paste is checked against the model plan first so a refusal keeps both the
   * project and the clipboard intact and explains itself in the panel.
   */
  function pasteAt(at: number) {
    if (!clipboard) {
      setNotice('剪贴板为空');
      return;
    }
    if (clipboard.projectId !== project.id) {
      setNotice('剪贴板来自另一个工程，本轮暂不支持跨工程粘贴');
      return;
    }
    if (clipboard.pageId !== page.id) {
      setNotice('剪贴板来自另一页，本轮暂不支持跨页粘贴');
      return;
    }
    const plan = planClipboardPaste(page, clipboard, at);
    if (!plan.ok) {
      setNotice(pasteRefusalMessage(plan));
      return;
    }
    onCommand({ type: 'clips.paste', pageId: page.id, at: roundMilliseconds(at), clipboard });
  }

  function clipStartOf(ref: ClipRef) {
    const clip = findClip(page, ref);
    if (!clip) return null;
    return ref.kind === 'layer' ? (clip as Layer).appearAt : (clip as AudioClip).startAt;
  }

  /** `对象 2` / `音频 1`: the label refusals point at, matching the track heads. */
  function trackLabelOf(ref: ClipRef) {
    const clip = findClip(page, ref);
    if (!clip) return '';
    const trackId = (clip as Layer | AudioClip).trackId;
    const objectIndex = page.objectTracks.findIndex((track) => track.id === trackId);
    if (objectIndex >= 0) return trackLabel(page.objectTracks.length, objectIndex);
    const audioIndex = page.audioTracks.findIndex((track) => track.id === trackId);
    return audioIndex >= 0 ? audioTrackLabel(audioIndex) : '';
  }

  /**
   * One uniform delta for a multi-clip move, clamped once against the deepest
   * member so a group never loses its internal spacing at 0 s or the page end.
   */
  function groupDelta(refs: ClipRef[], requested: number) {
    const starts = refs
      .map((ref) => clipStartOf(ref))
      .filter((value): value is number => value !== null);
    return uniformShift(starts, requested, PAGE_TIME_LIMIT);
  }

  function nudgeSelection(delta: number) {
    const refs = expandGroups(selectedRefs);
    if (refs.length > 1) {
      const locked = refs.find((ref) => clipLocked(page, ref));
      if (locked) {
        setNotice('所选内容包含锁定轨道（' + trackLabelOf(locked) + '），无法整体移动');
        return;
      }
      const shift = groupDelta(refs, delta);
      if (shift === 0) return;
      const moves = refs.map((ref) => ({
        clip: ref,
        start: roundMilliseconds((clipStartOf(ref) ?? 0) + shift),
      }));
      onCommand({ type: 'clips.move', pageId: page.id, moves });
      return;
    }
    if (selection?.kind === 'layer') {
      const layer = page.layers.find((item) => item.id === selection.id);
      if (!layer) return;
      const objectIndex = page.objectTracks.findIndex((track) => track.id === layer.trackId);
      if (page.objectTracks[objectIndex]?.locked) {
        setNotice(trackLabel(page.objectTracks.length, objectIndex) + ' 已锁定');
        return;
      }
      onCommand({
        type: 'layer.patch',
        pageId: page.id,
        layerId: layer.id,
        patch: {
          appearAt: clamp(roundMilliseconds(layer.appearAt + delta), 0, PAGE_TIME_LIMIT),
        },
      });
    } else if (selection?.kind === 'audio') {
      const clip = page.audioClips.find((item) => item.id === selection.id);
      if (!clip) return;
      const audioIndex = page.audioTracks.findIndex((track) => track.id === clip.trackId);
      if (page.audioTracks[audioIndex]?.locked) {
        setNotice(audioTrackLabel(audioIndex) + ' 已锁定');
        return;
      }
      onCommand({
        type: 'audio.patch',
        pageId: page.id,
        clipId: clip.id,
        patch: {
          startAt: clamp(roundMilliseconds(clip.startAt + delta), 0, PAGE_TIME_LIMIT),
        },
      });
    }
  }

  function onTimelineKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (isTyping(event.target)) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
      const payload = captureClipboard(page, project.id, expandGroups(selectedRefs));
      if (payload) {
        event.preventDefault();
        setClipboard(payload);
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'x') {
      if (selectedRefs.length) {
        event.preventDefault();
        deleteSelection(expandGroups(selectedRefs), true);
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
      event.preventDefault();
      pasteAt(time);
      return;
    }
    if (event.key.toLowerCase() === 'm' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      onCommand({ type: 'marker.add', pageId: page.id, at: time });
      return;
    }
    if (isPlaybackSpace(event.nativeEvent, event.currentTarget.ownerDocument)) {
      event.preventDefault();
      if (!event.repeat) togglePlay();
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

  function beginRangeDrag(event: ReactPointerEvent<HTMLElement>, mode: 'pan' | 'left' | 'right') {
    const inputWindow = event.currentTarget.ownerDocument.defaultView ?? window;
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = rangeRef.current?.getBoundingClientRect();
    if (!rect) return;
    const startX = event.clientX;
    const original = { ...view };
    const minimum = Math.min(editingEnd, 0.5);
    const move = (moveEvent: PointerEvent) => {
      const delta = ((moveEvent.clientX - startX) / rect.width) * editingEnd;
      if (mode === 'pan') {
        const shift = clamp(delta, -original.start, editingEnd - original.end);
        setView({ start: original.start + shift, end: original.end + shift });
      } else if (mode === 'left') {
        setView({
          start: clamp(original.start + delta, 0, original.end - minimum),
          end: original.end,
        });
      } else {
        const nextEnd = clamp(original.end + delta, original.start + minimum, PAGE_TIME_LIMIT);
        if (nextEnd > duration) setRangeExtent((current) => Math.max(current, nextEnd));
        setView({ start: original.start, end: nextEnd });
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
    const rect = group.querySelector('.timeline-rows')?.getBoundingClientRect();
    if (!rect) return null;
    const rowHeight = kind === 'object' ? objectRowHeight : audioRowHeight;
    const index = Math.floor(
      (clientY - rect.top) /
        (rect.height / (kind === 'object' ? page.objectTracks.length : page.audioTracks.length) ||
          rowHeight),
    );
    const tracks = kind === 'object' ? page.objectTracks : page.audioTracks;
    return tracks[index]?.id ?? null;
  }

  function snapClipEdges(
    start: number,
    end: number,
    excludeId: string,
    minimum: number,
    maximum: number,
    mode: GestureMode,
  ) {
    if (!snapEnabled) {
      setSnapGuide(null);
      return { start, end };
    }
    // Edges snap to clip borders, the playhead and page markers alike.
    const candidates = [time, ...page.markers.map((marker) => marker.at)];
    for (const layer of page.layers) {
      if (layer.id === excludeId) continue;
      candidates.push(layer.appearAt, layerClipEnd(page, layer, duration));
    }
    for (const clip of page.audioClips) {
      if (clip.id === excludeId) continue;
      candidates.push(clip.startAt, clip.startAt + clip.duration);
    }
    const snapped = snapEdges({
      start,
      end,
      minimum,
      maximum,
      mode,
      candidates,
      threshold: 8 / cssPx,
    });
    setSnapGuide(snapped.guide);
    return { start: snapped.start, end: snapped.end };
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
        let start = clamp(gesture.originalStart + delta, gap.start, Math.max(gap.start, maxStart));
        let end = gesture.openEnded ? duration : start + length;
        const snapped = snapClipEdges(start, end, gesture.id, gap.start, maxStart, 'move');
        const snappedStart = clamp(snapped.start, gap.start, Math.max(gap.start, maxStart));
        start = snappedStart;
        end = gesture.openEnded ? duration : start + length;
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
        let start = clamp(
          gesture.originalStart + delta,
          gap.start,
          gesture.originalEnd - MIN_CLIP_SECONDS,
        );
        const snapped = snapClipEdges(
          start,
          gesture.originalEnd,
          gesture.id,
          gap.start,
          gesture.originalEnd - MIN_CLIP_SECONDS,
          'trim-start',
        );
        start = snapped.start;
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
        let end = clamp(
          gesture.originalEnd + delta,
          gesture.originalStart + MIN_CLIP_SECONDS,
          Math.min(gap.end, PAGE_TIME_LIMIT),
        );
        const snapped = snapClipEdges(
          gesture.originalStart,
          end,
          gesture.id,
          gesture.originalStart + MIN_CLIP_SECONDS,
          Math.min(gap.end, PAGE_TIME_LIMIT),
          'trim-end',
        );
        end = snapped.end;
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
      let start = clamp(
        gesture.originalStart + delta,
        gap.start,
        Math.max(gap.start, Math.min(gap.end, PAGE_TIME_LIMIT) - length),
      );
      const snapped = snapClipEdges(
        start,
        start + length,
        gesture.id,
        gap.start,
        Math.min(gap.end, PAGE_TIME_LIMIT) - length,
        'move',
      );
      start = clamp(
        snapped.start,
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
      let start = clamp(
        gesture.originalStart + delta,
        sourceFloor,
        gesture.originalEnd - MIN_CLIP_SECONDS,
      );
      const snapped = snapClipEdges(
        start,
        gesture.originalEnd,
        gesture.id,
        sourceFloor,
        gesture.originalEnd - MIN_CLIP_SECONDS,
        'trim-start',
      );
      const snappedStart = snapped.start;
      const offset = Math.max(0, gesture.offset + (snappedStart - gesture.originalStart));
      gesture.preview = {
        kind: 'audio',
        id: gesture.id,
        trackId: gesture.originalTrackId,
        start: snappedStart,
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
      let end = clamp(
        gesture.originalEnd + delta,
        gesture.originalStart + MIN_CLIP_SECONDS,
        Math.max(gesture.originalStart + MIN_CLIP_SECONDS, maxEnd),
      );
      end = snapClipEdges(
        gesture.originalStart,
        end,
        gesture.id,
        gesture.originalStart + MIN_CLIP_SECONDS,
        Math.max(gesture.originalStart + MIN_CLIP_SECONDS, maxEnd),
        'trim-end',
      ).end;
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
    const refs = gesture.refs;
    if (gesture.mode === 'move' && refs.length > 1) {
      const locked = refs.find((ref) => clipLocked(page, ref));
      if (locked) {
        setNotice('所选内容包含锁定轨道（' + trackLabelOf(locked) + '），无法整体移动');
        return;
      }
      const sourceTracks = gesture.kind === 'layer' ? page.objectTracks : page.audioTracks;
      const sourceIndex = sourceTracks.findIndex((track) => track.id === gesture.originalTrackId);
      const destinationIndex = sourceTracks.findIndex((track) => track.id === preview.trackId);
      const trackDelta =
        sourceIndex >= 0 && destinationIndex >= 0 ? destinationIndex - sourceIndex : 0;
      // The dragged clip's preview delta applies to every member, clamped once so
      // no member is shifted on its own (which the model rejects as GROUP_MOVE).
      const shift = groupDelta(refs, preview.start - gesture.originalStart);
      const moves = [];
      for (const ref of refs) {
        const clip = findClip(page, ref);
        if (!clip) continue;
        const originalTrackId =
          ref.kind === 'layer' ? (clip as Layer).trackId : (clip as AudioClip).trackId;
        let nextTrack = originalTrackId;
        if (ref.kind === gesture.kind && trackDelta !== 0) {
          const family = ref.kind === 'layer' ? page.objectTracks : page.audioTracks;
          const index = family.findIndex((track) => track.id === originalTrackId);
          const shifted = family[index + trackDelta];
          if (!shifted) {
            setNotice('轨道空间不足，无法整体换轨');
            return;
          }
          nextTrack = shifted.id;
        }
        const start = ref.kind === 'layer' ? (clip as Layer).appearAt : (clip as AudioClip).startAt;
        moves.push({
          clip: ref,
          start: roundMilliseconds(start + shift),
          ...(nextTrack !== originalTrackId ? { trackId: nextTrack } : {}),
        });
      }
      onCommand({ type: 'clips.move', pageId: page.id, moves });
      return;
    }
    const start = clamp(roundTime(preview.start, 0.001), 0, PAGE_TIME_LIMIT);
    const end = clamp(roundTime(preview.end, 0.001), start + MIN_CLIP_SECONDS, PAGE_TIME_LIMIT);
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
    };
    if (gesture.mode !== 'move') {
      patch.duration = Math.max(MIN_CLIP_SECONDS, end - start);
      patch.offset = Math.max(0, roundTime(preview.offset ?? gesture.offset, 0.001));
    }
    const sameTrack = preview.trackId === gesture.originalTrackId;
    const sameStart = Math.abs(start - gesture.originalStart) < 0.001;
    const sameLength =
      Math.abs(end - start - (gesture.originalEnd - gesture.originalStart)) < 0.001;
    const sameOffset = Math.abs((patch.offset ?? gesture.offset) - gesture.offset) < 0.001;
    if (sameTrack && sameStart && sameLength && sameOffset) return;
    onCommand({ type: 'audio.patch', pageId: page.id, clipId: gesture.id, patch });
  }

  function beginGesture(
    event: ReactPointerEvent<HTMLElement>,
    kind: 'layer' | 'audio',
    id: string,
    mode: GestureMode,
    additive = false,
  ) {
    const inputWindow = event.currentTarget.ownerDocument.defaultView ?? window;
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    setPlaying(false);
    function locked(message: string) {
      const el = event.currentTarget;
      held.current = true;
      el.setPointerCapture(event.pointerId);
      const release = () => {
        held.current = false;
        showNotice(null);
        el.removeEventListener('lostpointercapture', release);
        inputWindow.removeEventListener('blur', release);
      };
      el.addEventListener('lostpointercapture', release);
      inputWindow.addEventListener('blur', release);
      setNotice(message);
    }
    if (kind === 'layer') {
      const layer = page.layers.find((item) => item.id === id);
      if (!layer) return;
      const track = page.objectTracks.find((item) => item.id === layer.trackId);
      if (track?.locked) {
        const index = page.objectTracks.findIndex((item) => item.id === layer.trackId);
        locked(trackLabel(page.objectTracks.length, index) + ' 已锁定，先解锁再移动或裁剪');
        return;
      }
      // Shift toggles the clip in the selection; a plain press on an already
      // selected clip keeps the whole set so the drag moves all of it.
      let refs = expandGroups(selectedRefs);
      if (additive || !refs.some((ref) => ref.kind === kind && ref.id === id))
        refs = selectRef({ kind, id }, additive);
      else {
        setSelection({ kind: 'layer', id: layer.id });
        onSelectTrack(layer.trackId);
        reportLayer(layer.id);
      }
      const originalEnd = layerClipEnd(page, layer, duration);
      if (!refs.some((ref) => ref.kind === kind && ref.id === id)) return;
      const gesture: Gesture = {
        refs,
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
      followClip(gesture);
      return;
    }
    const clip = page.audioClips.find((item) => item.id === id);
    if (!clip) return;
    const audioTrack = page.audioTracks.find((item) => item.id === clip.trackId);
    if (audioTrack?.locked) {
      const index = page.audioTracks.findIndex((item) => item.id === clip.trackId);
      locked(audioTrackLabel(index) + ' 已锁定，先解锁再移动或裁剪');
      return;
    }
    let refs = expandGroups(selectedRefs);
    if (additive || !refs.some((ref) => ref.kind === kind && ref.id === id))
      refs = selectRef({ kind, id }, additive);
    else {
      setSelection({ kind: 'audio', id: clip.id });
      onSelectTrack(clip.trackId);
      reportLayer('');
    }
    const asset = project.assets.find((item) => item.id === clip.assetId);
    if (!refs.some((ref) => ref.kind === kind && ref.id === id)) return;
    const gesture: Gesture = {
      refs,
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
    followClip(gesture);

    function followClip(gesture: Gesture) {
      gestureRef.current = gesture;
      setDraft(gesture.preview);
      let last: PointerEvent | null = null;
      let frame = 0;
      let previous = 0;
      let start = view.start;
      const rect = rightRef.current!.getBoundingClientRect();
      const originalX = gesture.startX;
      function tick(now: number) {
        if (!last) return;
        const direction =
          last.clientX >= rect.right - 16 ? 1 : last.clientX <= rect.left + 12 ? -1 : 0;
        start = clamp(
          start + (direction * span * Math.min(now - previous, 80)) / 1500,
          0,
          PAGE_TIME_LIMIT - span,
        );
        previous = now;
        setView({ start, end: start + span });
        gesture.startX = originalX - (start - view.start) * gesture.pps;
        updateGesture(last, gesture);
        frame = direction ? inputWindow.requestAnimationFrame(tick) : 0;
      }
      function move(e: PointerEvent) {
        if (e.pointerId !== event.pointerId) return;
        last = e;
        updateGesture(e, gesture);
        if (
          !frame &&
          gesture.moved &&
          (e.clientX >= rect.right - 16 || e.clientX <= rect.left + 12)
        ) {
          previous = inputWindow.performance.now();
          frame = inputWindow.requestAnimationFrame(tick);
        }
      }
      function end(e: Event) {
        if ('pointerId' in e && e.pointerId !== event.pointerId) return;
        inputWindow.cancelAnimationFrame(frame);
        inputWindow.removeEventListener('pointermove', move);
        inputWindow.removeEventListener('pointerup', end);
        inputWindow.removeEventListener('pointercancel', end);
        inputWindow.removeEventListener('blur', end);
        gestureRef.current = null;
        setDraft(null);
        setSnapGuide(null);
        if (gesture.moved && e.type === 'pointerup') commitGesture(gesture);
      }
      inputWindow.addEventListener('pointermove', move);
      inputWindow.addEventListener('pointerup', end);
      inputWindow.addEventListener('pointercancel', end);
      inputWindow.addEventListener('blur', end);
    }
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
      at: roundTime(at, 0.001),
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

  function openMenu(event: React.MouseEvent<HTMLElement>) {
    const target = event.target as HTMLElement;
    const markerId = target.closest<HTMLElement>('[data-marker-id]')?.dataset.markerId;
    if (markerId) {
      event.preventDefault();
      const doc = event.currentTarget.ownerDocument;
      setMenu({
        doc,
        x: event.clientX,
        y: event.clientY,
        actions: [
          {
            label: '删除标记',
            run: () => onCommand({ type: 'marker.delete', pageId: page.id, markerId }),
          },
        ],
      });
      return;
    }
    const region = target.closest('.timeline-group, .timeline-heads');
    if (!region) return;
    event.preventDefault();
    const group = region.classList.contains('object') ? 'object' : 'audio';
    const tracks = group === 'object' ? page.objectTracks : page.audioTracks;
    const trackId = target.closest<HTMLElement>('[data-track-id]')?.dataset.trackId;
    const track = tracks.find((item) => item.id === trackId);
    const audioId = target.closest<HTMLElement>('[data-clip-id]')?.dataset.clipId;
    const layerId = target.closest<HTMLElement>('[data-layer-id]')?.dataset.layerId;
    const clicked: ClipRef | null = layerId
      ? { kind: 'layer', id: layerId }
      : audioId
        ? { kind: 'audio', id: audioId }
        : null;
    let refs: ClipRef[] = [];
    if (clicked) {
      const current = selectedRefs.some((ref) => clipRefKey(ref) === clipRefKey(clicked))
        ? selectedRefs
        : [clicked];
      refs = expandGroups(current);
      if (!selectedRefs.some((ref) => clipRefKey(ref) === clipRefKey(clicked))) selectRef(clicked);
    }
    const actions: MenuAction[] = [];
    const canPaste = Boolean(
      clipboard?.entries.length &&
      clipboard.pageId === page.id &&
      clipboard.projectId === project.id,
    );
    if (clicked && refs.length) {
      const lock = refs.some((ref) => clipLocked(page, ref));
      const grouped = refs.some((ref) => clipGroupId(page, ref));
      const enabled = refs.some((ref) => findClip(page, ref)?.enabled === false);
      actions.push({
        label: '剪切',
        disabled: lock,
        run: () => deleteSelection(refs, true),
      });
      actions.push({
        label: '复制',
        run: () => {
          const next = captureClipboard(page, project.id, refs);
          if (next) setClipboard(next);
        },
      });
      actions.push({
        label: '删除',
        disabled: lock,
        run: () => {
          onCommand({ type: 'clips.delete', pageId: page.id, clips: refs });
          setSelectedRefs([]);
          setSelection(null);
          reportLayer('');
        },
      });
      actions.push({
        label: enabled ? '启用' : '停用',
        run: () => onCommand({ type: 'clips.setEnabled', pageId: page.id, clips: refs, enabled }),
      });
      if (refs.length >= 2 && !grouped)
        actions.push({
          label: '编组',
          run: () => onCommand({ type: 'clips.group', pageId: page.id, clips: refs }),
        });
      if (grouped)
        actions.push({
          label: '取消编组',
          run: () => onCommand({ type: 'clips.ungroup', pageId: page.id, clips: refs }),
        });
      const audio =
        refs.length === 1 && refs[0].kind === 'audio'
          ? page.audioClips.find((item) => item.id === refs[0].id)
          : undefined;
      if (audio)
        actions.push({
          label: audio.loop ? '关闭片段循环' : '循环播放片段',
          run: () =>
            onCommand({
              type: 'audio.patch',
              pageId: page.id,
              clipId: audio.id,
              patch: { loop: !audio.loop },
            }),
        });
    } else {
      actions.push({
        label: group === 'object' ? '添加对象轨' : '添加音频轨',
        run: () => addTrack(group),
      });
      if (track) {
        if (target.closest('.timeline-head-row')) {
          actions.push({ label: '重命名轨道', run: () => setRenaming(track.id) });
          const index = tracks.findIndex((item) => item.id === track.id);
          for (const step of [-1, 1])
            actions.push({
              label: step < 0 ? '上移一层' : '下移一层',
              disabled: track.locked || index + step < 0 || index + step >= tracks.length,
              run: () => reorderTrack(group, track.id, index + step),
            });
        }
        actions.push({
          label: track.locked ? '解锁轨道' : '锁定轨道',
          run: () => patchTrack(group, track.id, { locked: !track.locked }),
        });
        actions.push({
          label: '删除轨道',
          disabled: !canDeleteTimelineTrack(page, group, track.id),
          run: () => {
            const clips = group === 'object' ? page.layers : page.audioClips;
            const count = clips.filter((clip) => clip.trackId === track.id).length;
            if (count) {
              const index = tracks.findIndex((item) => item.id === track.id);
              setPendingDelete({
                pageId: page.id,
                group,
                trackId: track.id,
                count,
                label:
                  group === 'object' ? trackLabel(tracks.length, index) : audioTrackLabel(index),
              });
              return;
            }
            onCommand({ type: 'track.delete', pageId: page.id, group, trackId: track.id });
          },
        });
      }
      if (canPaste) actions.push({ label: '粘贴', run: () => pasteAt(time) });
    }
    const doc = event.currentTarget.ownerDocument;
    setMenu({
      doc,
      x: Math.max(0, Math.min(event.clientX, doc.documentElement.clientWidth - 156)),
      y: Math.max(
        0,
        Math.min(event.clientY, doc.documentElement.clientHeight - 12 - actions.length * 32),
      ),
      actions,
    });
  }

  const objectRange = (layer: Layer) => {
    const start = layer.appearAt;
    const end = layerClipEnd(page, layer, duration);
    return { start, end };
  };

  return (
    <section
      ref={rootRef}
      className={'page-timeline' + (playing ? ' previewing' : '')}
      aria-label="时间线"
      data-testid="page-timeline"
      onPointerDownCapture={(event) => {
        pointerAnchor.current = { x: event.clientX, y: event.clientY };
      }}
      onDropCapture={(event) => {
        pointerAnchor.current = { x: event.clientX, y: event.clientY };
      }}
      onKeyDownCapture={() => {
        pointerAnchor.current = null;
      }}
      onKeyDown={onTimelineKeyDown}
      onContextMenu={openMenu}
    >
      {notice && <FloatingNotice message={notice} />}
      {pendingDelete && pendingDelete.pageId === page.id && (
        <dialog
          className="timeline-delete-dialog"
          ref={deleteDialog}
          aria-label="删除轨道"
          onCancel={() => setPendingDelete(null)}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <p>
            删除{pendingDelete.label}及其中的 {pendingDelete.count} 个片段？
          </p>
          <div>
            <button type="button" autoFocus onClick={() => setPendingDelete(null)}>
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                onCommand({
                  type: 'track.delete',
                  pageId: page.id,
                  group: pendingDelete.group,
                  trackId: pendingDelete.trackId,
                });
                setPendingDelete(null);
              }}
            >
              删除
            </button>
          </div>
        </dialog>
      )}

      <div className="timeline-workarea">
        <div className="timeline-main" ref={mainRef}>
          <div className="timeline-left">
            <div className="timeline-left-tools">
              <div className="timeline-clock-row">
                <input
                  aria-label="当前时间"
                  data-testid="timeline-timecode"
                  title="单击输入精确时间，横拖浏览"
                  value={clockDraft}
                  onChange={(event) => setClockDraft(event.currentTarget.value)}
                  onPointerDown={beginClockScrub}
                  onFocus={(event) => event.currentTarget.select()}
                  onBlur={() => setClockDraft(formatTimecode(time))}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      const parsed = parseTimecode(clockDraft);
                      if (parsed !== null) seek(parsed);
                      else setClockDraft(formatTimecode(time));
                      event.currentTarget.blur();
                    } else if (event.key === 'Escape') {
                      setClockDraft(formatTimecode(time));
                      event.currentTarget.blur();
                    }
                  }}
                />
                <span aria-hidden="true">/</span>
                <input
                  aria-label="页面时长"
                  title="设置页面时长，输入秒数或时间码。已有内容决定最短可用长度。"
                  value={durationDraft ?? formatTimecode(duration)}
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) => setDurationDraft(event.currentTarget.value)}
                  onBlur={(event) => {
                    if (durationDraft === null) return;
                    const seconds = parseTimecode(event.currentTarget.value);
                    setDurationDraft(null);
                    if (seconds === null || seconds < 0.1 || seconds > PAGE_TIME_LIMIT) {
                      setNotice('请输入至少 0.1 且不超过 ' + PAGE_TIME_LIMIT + ' 秒的时长');
                      return;
                    }
                    if (seconds !== duration) {
                      onCommand({
                        type: 'page.patch',
                        pageId: page.id,
                        patch: { minimumDuration: seconds },
                      });
                      const end = timelineExtent(project, { ...page, minimumDuration: seconds });
                      setPlaying(false);
                      if (time > end) onTime(end);
                      setView({ start: 0, end });
                      if (seconds < end) setNotice('已有片段延伸至 ' + formatTimecode(end));
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                    else if (event.key === 'Escape') {
                      event.stopPropagation();
                      setDurationDraft(null);
                      event.currentTarget.value = formatTimecode(duration);
                      event.currentTarget.blur();
                    }
                  }}
                />
              </div>
              <div className="timeline-tools" role="toolbar" aria-label="时间线工具">
                <button
                  type="button"
                  className="timeline-play"
                  aria-label={playing ? '暂停' : '播放'}
                  aria-pressed={playing}
                  title={playing ? '暂停（空格）' : '播放（空格）'}
                  data-testid="timeline-play"
                  onClick={togglePlay}
                >
                  <span aria-hidden="true">{playing ? '❚❚' : '▶'}</span>
                </button>
                <button
                  type="button"
                  aria-label="适应整页"
                  title="适应整页"
                  data-testid="timeline-fit"
                  onClick={fitTimeline}
                >
                  <span aria-hidden="true">⤢</span>
                </button>
                <button
                  type="button"
                  aria-label={snapEnabled ? '关闭吸附' : '开启吸附'}
                  aria-pressed={snapEnabled}
                  onClick={() => setSnapEnabled((value) => !value)}
                  title="吸附"
                >
                  <span aria-hidden="true">⌖</span>
                </button>
                <button
                  type="button"
                  aria-label="添加页面标记"
                  title="标记（M）"
                  data-testid="timeline-add-marker"
                  onClick={() => onCommand({ type: 'marker.add', pageId: page.id, at: time })}
                >
                  <span aria-hidden="true">◆</span>
                </button>
                <button
                  type="button"
                  aria-label="时间线显示设置"
                  aria-expanded={Boolean(settingsMenu)}
                  data-testid="timeline-settings"
                  title="时间线显示设置"
                  onClick={(event) => {
                    if (settingsMenu) {
                      setSettingsMenu(null);
                      return;
                    }
                    const rect = event.currentTarget.getBoundingClientRect();
                    setSettingsMenu({
                      doc: event.currentTarget.ownerDocument,
                      left: rect.left,
                      top: rect.bottom + 2,
                    });
                  }}
                >
                  <span aria-hidden="true">⚙</span>
                </button>
                <TimelineWindowControls
                  time={time}
                  duration={duration}
                  playing={playing}
                  toggle={() => setPlaying((value) => !value)}
                  seek={seek}
                />
              </div>
            </div>
            <div className="timeline-heads object" style={{ flexGrow: split, flexBasis: 0 }}>
              <div
                className="timeline-heads-inner"
                style={{
                  top: 'auto',
                  bottom: -objectBottomOffset,
                }}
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
                      data-insert={
                        insertLine?.id === track.id
                          ? insertLine.after
                            ? 'after'
                            : 'before'
                          : undefined
                      }
                    >
                      {renaming === track.id ? (
                        renameField('object', track)
                      ) : (
                        <button
                          type="button"
                          className="timeline-track-select"
                          onDoubleClick={() => setRenaming(track.id)}
                          title={track.name + ' · 对象 ' + number}
                          {...dragHead('object', track.id, track.locked)}
                        >
                          <span className="timeline-track-index">对象 {number}</span>
                          <strong>{track.name}</strong>
                        </button>
                      )}
                      <TrackArrows
                        label={trackLabel(page.objectTracks.length, index)}
                        index={index}
                        count={page.objectTracks.length}
                        locked={track.locked}
                        move={(to) => reorderTrack('object', track.id, to)}
                      />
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
                        <TrackLock locked={track.locked} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="timeline-divider-spacer" style={{ height: DIVIDER_HEIGHT }} />
            <div className="timeline-heads audio" style={{ flexGrow: 1 - split, flexBasis: 0 }}>
              <div className="timeline-heads-inner" style={{ top: -audioScroll }}>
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
                    data-insert={
                      insertLine?.id === track.id
                        ? insertLine.after
                          ? 'after'
                          : 'before'
                        : undefined
                    }
                  >
                    {renaming === track.id ? (
                      renameField('audio', track)
                    ) : (
                      <button
                        type="button"
                        className="timeline-track-select"
                        onDoubleClick={() => setRenaming(track.id)}
                        title={audioTrackLabel(index)}
                        {...dragHead('audio', track.id, track.locked)}
                      >
                        <span className="timeline-track-index">{audioTrackLabel(index)}</span>
                        <strong>{track.name}</strong>
                      </button>
                    )}
                    <TrackArrows
                      label={audioTrackLabel(index)}
                      index={index}
                      count={page.audioTracks.length}
                      locked={track.locked}
                      move={(to) => reorderTrack('audio', track.id, to)}
                    />
                    <button
                      type="button"
                      className="timeline-track-toggle"
                      aria-label={(track.muted ? '取消静音' : '静音') + '音频轨 ' + (index + 1)}
                      title={track.muted ? '取消静音' : '静音整轨'}
                      onClick={() => patchTrack('audio', track.id, { muted: !track.muted })}
                    >
                      {track.muted ? '×' : '♫'}
                    </button>
                    <button
                      type="button"
                      className="timeline-track-toggle"
                      aria-label={(track.locked ? '解锁' : '锁定') + '音频轨 ' + (index + 1)}
                      title={track.locked ? '解锁音频轨' : '锁定音频轨'}
                      onClick={() => patchTrack('audio', track.id, { locked: !track.locked })}
                    >
                      <TrackLock locked={track.locked} />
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
                aria-valuemax={editingEnd}
                aria-valuenow={Number(view.start.toFixed(2))}
                aria-valuetext={formatSeconds(view.start) + ' 至 ' + formatSeconds(view.end)}
                onKeyDown={(event) => {
                  const step = (view.end - view.start) * (event.shiftKey ? 0.5 : 0.1);
                  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                    event.preventDefault();
                    const direction = event.key === 'ArrowRight' ? 1 : -1;
                    const start = clamp(view.start + direction * step, 0, editingEnd - span);
                    setView({ start, end: start + span });
                  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                    event.preventDefault();
                    const delta = event.key === 'ArrowDown' ? step : -step;
                    setView({
                      start: view.start,
                      end: clamp(view.end + delta, view.start + 0.5, PAGE_TIME_LIMIT),
                    });
                  }
                }}
              >
                <div className="timeline-range-track">
                  <div
                    className="timeline-range-thumb"
                    style={{
                      left: (view.start / editingEnd) * 100 + '%',
                      width: ((view.end - view.start) / editingEnd) * 100 + '%',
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
                      style={{ left: (time / editingEnd) * 100 + '%' }}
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
              aria-valuemax={editingEnd}
              aria-valuenow={Number(time.toFixed(3))}
              aria-valuetext={formatTimecode(time)}
              onPointerDown={(event) =>
                scrubTimeline(
                  event,
                  view,
                  (value) => {
                    setPlaying(false);
                    onTime(roundMilliseconds(value));
                  },
                  page.layers.some((layer) => layer.duration === null)
                    ? duration
                    : pageExtent({ ...page, minimumDuration: undefined }),
                  setView,
                )
              }
            >
              {minorTicks.map((tick) => (
                <span
                  key={'minor-' + tick}
                  className="timeline-subtick"
                  style={{ left: (tick - view.start) * cssPx }}
                  aria-hidden="true"
                />
              ))}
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

            <div className="timeline-markers" aria-label="页面标记">
              {showMarkers &&
                page.markers.map((marker) => (
                  <button
                    key={marker.id}
                    type="button"
                    className="timeline-page-marker"
                    data-marker-id={marker.id}
                    style={
                      {
                        left: (marker.at - view.start) * cssPx,
                        '--marker-color': marker.color,
                      } as React.CSSProperties
                    }
                    aria-label={'页面标记 ' + marker.label + ' ' + formatSeconds(marker.at)}
                    title={marker.label + ' · ' + formatSeconds(marker.at)}
                    onClick={() => seek(marker.at)}
                    onDoubleClick={() => setEditingMarker({ ...marker })}
                  />
                ))}
            </div>
            {snapGuide !== null && (
              <span
                className="timeline-snap-guide"
                style={{ left: (snapGuide - view.start) * cssPx }}
                aria-hidden="true"
              />
            )}
            <div
              className="timeline-group object"
              data-testid="timeline-object-group"
              ref={objectGroupRef}
              style={{ flexGrow: split, flexBasis: 0 }}
              onWheel={(event) => {
                setObjectScroll((value) => clampScroll('object', value - event.deltaY));
              }}
            >
              <div
                className="timeline-rows"
                style={{
                  top: 'auto',
                  bottom: -objectBottomOffset,
                }}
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
                      const selected = selectedRefs.some(
                        (ref) => ref.kind === 'layer' && ref.id === layer.id,
                      );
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
                              (layer.enabled === false ? ' disabled' : '') +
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
                              beginGesture(event, 'layer', layer.id, 'move', event.shiftKey)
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
                            {showThumbnails && layer.type === 'image' && layer.assetId && (
                              <img
                                className="timeline-clip-thumbnail"
                                src={assetURL(project, layer.assetId)}
                                alt=""
                                aria-hidden="true"
                              />
                            )}
                            {showNames && <span className="timeline-clip-label">{layer.name}</span>}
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
                scroll={objectOverflow - objectBottomOffset}
                onScroll={(value) => setObjectScroll(objectOverflow - clampScroll('object', value))}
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
                setSplit((value) =>
                  clamp(value + (event.key === 'ArrowDown' ? 0.02 : -0.02), 0.18, 0.82),
                );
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
              <div className="timeline-rows" style={{ top: -audioScroll }}>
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
                        const selected = selectedRefs.some(
                          (ref) => ref.kind === 'audio' && ref.id === clip.id,
                        );
                        return (
                          <div
                            role="button"
                            tabIndex={0}
                            className={
                              'timeline-clip audio-clip' +
                              (selected ? ' selected' : '') +
                              (clip.enabled === false ? ' disabled' : '') +
                              (track.muted ? ' muted' : '')
                            }
                            key={clip.id}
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
                            onPointerDown={(event) =>
                              beginGesture(event, 'audio', clip.id, 'move', event.shiftKey)
                            }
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
                            {showWaveforms && asset && (
                              <TimelineWaveform project={project} assetId={asset.id} />
                            )}
                            {showNames && (
                              <span className="timeline-clip-label">
                                {asset ? asset.name : '⚠ 素材缺失'}
                                {clip.loop ? ' ↻' : ''}
                                {clip.untilPageExit ? ' · 到页尾' : ''}
                              </span>
                            )}
                            <span className="timeline-clip-time">
                              {formatSeconds(start)} – {formatSeconds(end)}
                            </span>
                          </div>
                        );
                      })}
                    {!page.audioClips.some((clip) => clip.trackId === track.id) && (
                      <span className="timeline-lane-empty">拖入音频</span>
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
      </div>
      {editingMarker && (
        <form
          className="timeline-marker-editor"
          role="dialog"
          aria-modal="true"
          aria-label="编辑页面标记"
          onSubmit={(event) => {
            event.preventDefault();
            onCommand({
              type: 'marker.patch',
              pageId: page.id,
              markerId: editingMarker.id,
              patch: {
                label: editingMarker.label,
                color: editingMarker.color,
                note: editingMarker.note,
              },
            });
            setEditingMarker(null);
          }}
        >
          <label>
            名称
            <input
              autoFocus
              value={editingMarker.label}
              onChange={(event) =>
                setEditingMarker({ ...editingMarker, label: event.currentTarget.value })
              }
            />
          </label>
          <label>
            颜色
            <input
              type="color"
              value={editingMarker.color}
              onChange={(event) =>
                setEditingMarker({ ...editingMarker, color: event.currentTarget.value })
              }
            />
          </label>
          <label>
            备注
            <textarea
              value={editingMarker.note}
              onChange={(event) =>
                setEditingMarker({ ...editingMarker, note: event.currentTarget.value })
              }
            />
          </label>
          <div>
            <button type="button" onClick={() => setEditingMarker(null)}>
              取消
            </button>
            <button type="submit">保存标记</button>
          </div>
        </form>
      )}
      {settingsMenu &&
        createPortal(
          <div
            ref={settingsRef}
            className="timeline-display-menu"
            role="group"
            aria-label="时间线显示设置"
            style={{ left: settingsMenu.left, top: settingsMenu.top }}
          >
            <label>
              <input
                type="checkbox"
                checked={showNames}
                onChange={(event) => setShowNames(event.target.checked)}
              />
              片段名称
            </label>
            <label>
              <input
                type="checkbox"
                checked={showThumbnails}
                onChange={(event) => setShowThumbnails(event.target.checked)}
              />
              对象缩略图
            </label>
            <label>
              <input
                type="checkbox"
                checked={showWaveforms}
                onChange={(event) => setShowWaveforms(event.target.checked)}
              />
              音频波形
            </label>
            <label>
              <input
                type="checkbox"
                checked={showMarkers}
                onChange={(event) => setShowMarkers(event.target.checked)}
              />
              页面标记
            </label>
          </div>,
          settingsMenu.doc.body,
        )}
      {menu &&
        createPortal(
          <div
            className="timeline-context-menu"
            ref={menuRef}
            tabIndex={-1}
            role="menu"
            aria-label="时间线操作"
            style={{ left: menu.x, top: menu.y }}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setMenu(null);
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Escape') setMenu(null);
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const items = Array.from(
                  event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
                );
                if (!items.length) return;
                items[
                  (items.indexOf(event.target as HTMLButtonElement) +
                    (event.key === 'ArrowDown' ? 1 : -1) +
                    items.length) %
                    items.length
                ]?.focus();
              }
            }}
          >
            {menu.actions.map((action) => (
              <button
                type="button"
                role="menuitem"
                key={action.label}
                disabled={action.disabled}
                onClick={() => {
                  setMenu(null);
                  action.run();
                }}
              >
                {action.label}
              </button>
            ))}
          </div>,
          menu.doc.body,
        )}
    </section>
  );
}
