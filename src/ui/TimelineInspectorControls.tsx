import type { AudioClip, Layer, Motion } from '../core/project';
import { PAGE_TIME_LIMIT } from '../core/project';
import { roundMilliseconds } from '../core/timeline-model';
import { DEFAULT_PIVOT, motionLocalTimeAt, sampleMotion } from '../core/timeline';
import { Field } from './RibbonControls';
import { clamp, finite, formatSeconds, percent, roundTime } from './timeline-scale';

export type LayerPatch = Partial<Omit<Layer, 'id' | 'type'>>;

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
