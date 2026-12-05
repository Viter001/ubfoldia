import { useRef, useState } from 'react';
import {
  PAGE_TIME_LIMIT,
  type AudioClip,
  type AudioTrack,
  type KeyframeEasing,
} from '../core/project';
import { MAX_AUDIO_GAIN_DB, MIN_AUDIO_GAIN_DB, sampleAudioClip } from '../core/audio-effects';
import { Field } from './RibbonControls';
import { AudioClipControls } from './TimelineInspectorControls';

type Effects = NonNullable<AudioClip['audioEffects']>;
type Key = NonNullable<Effects['gainKeyframes']>[number];
type Patch = (patch: Partial<AudioClip>) => void;
const easingNames: Record<KeyframeEasing, string> = {
  linear: '线性',
  'ease-in': '缓入',
  'ease-out': '缓出',
  'ease-in-out': '缓入缓出',
  hold: '定格',
  bezier: '贝塞尔',
};
const bezierPresets: Partial<Record<KeyframeEasing, number[]>> = {
  'ease-in': [0.42, 0, 1, 1],
  'ease-out': [0, 0, 0.58, 1],
  'ease-in-out': [0.42, 0, 0.58, 1],
};
const MAX_AUDIO_KEYFRAMES = 64;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}
function Envelope({
  clip,
  prop,
  time,
  seek,
  patch,
}: {
  clip: AudioClip;
  prop: 'gainKeyframes' | 'panKeyframes';
  time: number;
  seek: (time: number) => void;
  patch: Patch;
}) {
  const gain = prop === 'gainKeyframes';
  const keys = clip.audioEffects?.[prop] ?? [];
  const min = gain ? MIN_AUDIO_GAIN_DB : -1,
    max = gain ? MAX_AUDIO_GAIN_DB : 1;
  const duration = Math.max(0.001, clip.duration);
  const t =
    Math.round(Math.max(clip.startAt, Math.min(time, clip.startAt + duration)) * 1000) / 1000;
  const index = keys.findIndex((k) => Math.abs(k.time - t) < 0.0006);
  const current = keys[index];
  const sampled = sampleAudioClip(clip, t);
  const base = gain ? (sampled.baseGainDb ?? -60) : sampled.pan;
  const [drag, setDrag] = useState<{ index: number; time: number; value: number } | null>(null);
  const [sliderDraft, setSliderDraft] = useState<number | null>(null);
  const dragRef = useRef<typeof drag>(null);
  function dragValue(event: React.PointerEvent<HTMLDivElement>, index: number) {
    const r = event.currentTarget.getBoundingClientRect();
    const lower = keys[index - 1] ? keys[index - 1].time + 0.001 : clip.startAt;
    const upper = keys[index + 1] ? keys[index + 1].time - 0.001 : clip.startAt + duration;
    const next = {
      index,
      time: Math.max(
        lower,
        Math.min(
          upper,
          Math.round((clip.startAt + ((event.clientX - r.left) / r.width) * duration) * 1000) /
            1000,
        ),
      ),
      value: Math.max(
        min,
        Math.min(max, min + ((95 - ((event.clientY - r.top) / r.height) * 100) / 90) * (max - min)),
      ),
    };
    dragRef.current = next;
    setDrag(next);
  }
  const [expanded, setExpanded] = useState(false);
  const save = (next: Key[]) =>
    patch({
      audioEffects: {
        ...clip.audioEffects,
        [prop]: next
          .slice(0, MAX_AUDIO_KEYFRAMES)
          .map((key) => ({ ...key, time: clamp(finite(key.time), 0, PAGE_TIME_LIMIT) }))
          .sort((a, b) => a.time - b.time),
      },
    });
  const change = (part: Partial<Key>) =>
    save(keys.map((k, i) => (i === index ? { ...k, ...part } : k)));
  const point = (k: Key) => [
    clamp(((k.time - clip.startAt) / duration) * 100, 0, 100),
    95 - ((clamp(finite(k.value), min, max) - min) / (max - min)) * 90,
  ];
  const zeroY = 95 - ((0 - min) / (max - min)) * 90;
  const playheadX = ((t - clip.startAt) / duration) * 100;
  const shown = drag ? keys.map((k, i) => (i === drag.index ? { ...k, ...drag } : k)) : keys;
  const path = shown
    .map((k, i) => {
      const [x, y] = point(k);
      if (!i) return 'M ' + x + ' ' + y;
      const prev = shown[i - 1],
        [a, b] = point(prev);
      if (prev.easing === 'hold') return 'H ' + x + ' V ' + y;
      const c = prev.easing === 'bezier' ? prev.bezier : bezierPresets[prev.easing ?? 'linear'];
      if (!c) return 'L ' + x + ' ' + y;
      return (
        'C ' +
        [a + (x - a) * c[0], b + (y - b) * c[1], a + (x - a) * c[2], b + (y - b) * c[3], x, y].join(
          ' ',
        )
      );
    })
    .join(' ');
  function setValue(value: number) {
    value = clamp(finite(value), min, max);
    setSliderDraft(null);
    if (current) change({ value });
    else if (keys.length) {
      if (keys.length < MAX_AUDIO_KEYFRAMES) save([...keys, { time: t, value, easing: 'linear' }]);
    } else {
      // Writing a real envelope lifts a previous -Infinity mute in the same step.
      patch(gain ? { gainDb: value } : { pan: value });
    }
  }
  const keyLimitReached = !current && keys.length >= MAX_AUDIO_KEYFRAMES;
  const displayed = sliderDraft ?? current?.value ?? base;
  return (
    <>
      <div className="audio-envelope">
        <div className="audio-envelope-controls">
          <div className="audio-envelope-row">
            <Field
              label={gain ? '增益（dB）' : '声像（−100% 左 / +100% 右）'}
              type="number"
              min={gain ? min : -100}
              max={gain ? max : 100}
              step={gain ? 0.1 : 1}
              value={Number((displayed * (gain ? 1 : 100)).toFixed(2))}
              onChange={(v) => setValue(+v / (gain ? 1 : 100))}
            />
            <div className="audio-envelope-actions">
              <button
                type="button"
                aria-label={gain ? '音量关键帧' : '声像关键帧'}
                aria-pressed={Boolean(current)}
                disabled={keyLimitReached}
                title={keyLimitReached ? '关键帧上限 64' : undefined}
                onClick={() =>
                  current
                    ? save(keys.filter((k) => k !== current))
                    : save([...keys, { time: t, value: base, easing: 'linear' }])
                }
              >
                {current ? '◆ 移除关键帧' : '◇ 加关键帧'}
              </button>
              <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                曲线
              </button>
            </div>
          </div>
          <input
            className="audio-range"
            aria-label={gain ? '音量推子' : '声像推子'}
            type="range"
            min={min}
            max={max}
            step={gain ? 0.1 : 0.01}
            value={displayed}
            onChange={(e) => setSliderDraft(Number(e.currentTarget.value))}
            onPointerUp={(e) => setValue(Number(e.currentTarget.value))}
            onBlur={(e) => {
              if (sliderDraft !== null) setValue(Number(e.currentTarget.value));
            }}
            onKeyUp={(e) => {
              if (
                e.key.startsWith('Arrow') ||
                ['Home', 'End', 'PageUp', 'PageDown'].includes(e.key)
              )
                setValue(Number(e.currentTarget.value));
            }}
          />
        </div>
        <div
          className="audio-envelope-track"
          onPointerDown={(e) => {
            const keyIndex = (e.target as Element).getAttribute('data-key');
            if (keyIndex === null) {
              const r = e.currentTarget.getBoundingClientRect();
              seek(clip.startAt + (duration * (e.clientX - r.left)) / r.width);
              return;
            }
            const k = keys[+keyIndex];
            if (!k) return;
            seek(k.time);
            e.currentTarget.setPointerCapture(e.pointerId);
            dragRef.current = { index: +keyIndex, time: k.time, value: k.value };
            setDrag(dragRef.current);
          }}
          onPointerMove={(e) => {
            if (dragRef.current && keys[dragRef.current.index]) {
              dragValue(e, dragRef.current.index);
            }
          }}
          onPointerCancel={() => {
            dragRef.current = null;
            setDrag(null);
          }}
          onPointerUp={() => {
            const d = dragRef.current;
            dragRef.current = null;
            setDrag(null);
            const key = d ? keys[d.index] : undefined;
            if (!d || !key) return;
            if (key.time !== d.time || key.value !== d.value) {
              save(
                keys.map((k, i) => (i === d.index ? { ...k, time: d.time, value: d.value } : k)),
              );
              seek(d.time);
            }
          }}
        >
          <svg
            role="img"
            aria-label="片段关键帧时间线"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            <path
              d={'M 0 ' + zeroY + ' H 100'}
              stroke="var(--border)"
              strokeDasharray="3 3"
              vectorEffect="non-scaling-stroke"
            />
            {path && (
              <path
                d={path}
                fill="none"
                stroke="var(--accent)"
                strokeWidth={1.6}
                vectorEffect="non-scaling-stroke"
              />
            )}
            <path
              d={'M ' + playheadX + ' 0 v 100'}
              stroke="var(--muted)"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {shown.map((k, i) => {
            const [x, y] = point(k);
            const active = i === index;
            return (
              <span
                key={k.time}
                data-key={i}
                className={'audio-envelope-key' + (active ? ' active' : '')}
                style={{ left: x + '%', top: y + '%' }}
              />
            );
          })}
          <span className="audio-envelope-ref" style={{ top: zeroY + '%' }}>
            {gain ? '0 dB' : '居中'}
          </span>
        </div>
      </div>
      {expanded && (
        <div className="audio-envelope-curve">
          {keys.map((k) => (
            <button key={k.time} onClick={() => seek(k.time)}>
              {k.time.toFixed(2)} 秒
            </button>
          ))}
          {current && (
            <>
              <label>
                插值
                <select
                  value={current.easing ?? 'linear'}
                  onChange={(e) => change({ easing: e.target.value as KeyframeEasing })}
                >
                  {Object.entries(easingNames).map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {current.easing === 'bezier' &&
                (['X₁', 'Y₁', 'X₂', 'Y₂'] as const).map((label, i) => {
                  const y = i % 2 === 1;
                  const min = y ? -2 : 0;
                  const max = y ? 3 : 1;
                  return (
                    <Field
                      key={label}
                      type="number"
                      step={0.05}
                      min={min}
                      max={max}
                      label={label}
                      value={(current.bezier ?? [0.25, 0.1, 0.25, 1])[i]}
                      onChange={(v) => {
                        const curve: [number, number, number, number] = [
                          ...(current.bezier ?? ([0.25, 0.1, 0.25, 1] as const)),
                        ];
                        curve[i] = clamp(finite(+v), min, max);
                        change({ bezier: curve });
                      }}
                    />
                  );
                })}
            </>
          )}
        </div>
      )}
    </>
  );
}
export function AudioEffectsPanel({
  clip,
  track,
  name,
  time,
  seek,
  patch,
  remove,
  play,
  stop,
}: {
  clip: AudioClip;
  track: AudioTrack;
  name: string;
  time: number;
  seek: (v: number) => void;
  patch: Patch;
  remove: () => void;
  play: (id: string) => void;
  stop: () => void;
}) {
  const effects = clip.audioEffects ?? {};
  const filter = clip.filter ?? { type: 'none' as const, mix: 0.7, enabled: true };
  return (
    <section className="audio-effects" aria-label="音频效果控件">
      <div className="audio-effects-header">
        <span className="audio-effects-badge">音频</span>
        <strong>{name} · 音频效果</strong>
      </div>
      <fieldset disabled={track.locked}>
        {(['gainKeyframes', 'panKeyframes'] as const).map((prop) => {
          const gain = prop === 'gainKeyframes';
          const enable = gain ? 'volumeEnabled' : 'panEnabled';
          return (
            <details open key={prop}>
              <summary>fx {gain ? '音量' : '声像'}</summary>
              <div className="audio-effects-inline">
                <label className="audio-check">
                  <input
                    type="checkbox"
                    checked={effects[enable] !== false}
                    onChange={(e) =>
                      patch({ audioEffects: { ...effects, [enable]: e.target.checked } })
                    }
                  />
                  启用效果
                </label>
                {gain && (
                  <label className="audio-check">
                    <input
                      type="checkbox"
                      checked={clip.gainDb === null}
                      onChange={(e) => patch({ gainDb: e.target.checked ? null : 0 })}
                    />
                    静音（−∞ dB）
                  </label>
                )}
              </div>
              <Envelope {...{ clip, prop, time, seek, patch }} />
            </details>
          );
        })}
        <details open>
          <summary>fx 淡入淡出</summary>
          <div className="audio-effects-fades">
            {(['fadeIn', 'fadeOut'] as const).map((k) => {
              const fade = clip[k] ?? { curve: 'equal-power' as const, duration: 0 };
              return (
                <div key={k} className="audio-effects-inline">
                  <Field
                    type="number"
                    min={0}
                    max={PAGE_TIME_LIMIT}
                    step={0.05}
                    label={k === 'fadeIn' ? '片头淡入（秒）' : '片尾淡出（秒）'}
                    value={fade.duration}
                    onChange={(v) =>
                      patch({
                        [k]: {
                          ...fade,
                          duration: clamp(finite(+v), 0, PAGE_TIME_LIMIT),
                        },
                      })
                    }
                  />
                  <select
                    aria-label="淡化曲线"
                    value={fade.curve}
                    onChange={(e) => patch({ [k]: { ...fade, curve: e.target.value } })}
                  >
                    <option value="equal-power">等功率</option>
                    <option value="linear">线性</option>
                  </select>
                </div>
              );
            })}
          </div>
        </details>
        <details open>
          <summary>fx 声音滤镜</summary>
          <div className="audio-effects-inline">
            <label className="audio-check">
              <input
                type="checkbox"
                checked={filter.enabled}
                onChange={(e) => patch({ filter: { ...filter, enabled: e.target.checked } })}
              />
              启用滤镜
            </label>
            <select
              aria-label="滤镜预设"
              value={filter.type}
              onChange={(e) =>
                patch({ filter: { ...filter, type: e.target.value as typeof filter.type } })
              }
            >
              {Object.entries({
                none: '无',
                muffled: '隔墙闷声',
                phone: '电话回忆',
                reverb: '轻空间回声',
              }).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
            <Field
              label="混合度（%）"
              type="number"
              min={0}
              max={100}
              value={Math.round(filter.mix * 100)}
              onChange={(v) => patch({ filter: { ...filter, mix: clamp(finite(+v) / 100, 0, 1) } })}
            />
          </div>
        </details>
        <details>
          <summary>片段基础</summary>
          <label className="audio-check">
            <input
              type="checkbox"
              checked={clip.enabled}
              onChange={(e) => patch({ enabled: e.target.checked })}
            />
            启用片段
          </label>
          <AudioClipControls
            clip={clip}
            trackName={track.name}
            assetName={name}
            muted={track.muted}
            locked={track.locked}
            hideVolume
            onPatch={patch}
            onRemove={remove}
            onPlay={play}
            onStop={stop}
          />
        </details>
      </fieldset>
    </section>
  );
}
